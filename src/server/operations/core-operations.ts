/**
 * The catalog's seed: every operation this release renders.
 *
 * ## Declaration here, binding at the rendering
 *
 * A declaration is static — name, schema, codes, side effects, channel cells.
 * The OWNER FUNCTION is not named here, because it is per-`ProjectContext`
 * (a `DiscoveryCore` belongs to one project). The "one function per operation"
 * invariant is upheld at the rendering instead: every channel calls the same
 * `DiscoveryCore` method, and none of them re-derives its behaviour. Where that
 * is checkable it is checked — see `catalog.test.ts`.
 *
 * ## M39 read core — 15 operations, four-channel parity for twelve of fourteen
 *
 * All 15 are `project` scope and `direct` mediation. Three of
 * them (`check_consistency`, `search_entities`, `resolve_identity`) had no `rest`
 * rendering before 0.2.13; adding it is what made the parity claim true rather than
 * aspirational.
 *
 * 0.2.59 left exactly ONE `n/a` cell in the set: `get_page_outline` has no `rest`
 * rendering, and that is a decision with a recorded reason (see its declaration),
 * not a gap awaiting a route. 0.2.92 adds the second, with a disjoint reason:
 * `overview` has no `internal` rendering (see its declaration).
 *
 * ## `direct` is an expectation, not an exemption (0.2.92)
 *
 * For `cli` and `rest` the default `direct` fills the cell. For `internal` and
 * `mcp` it holds only with a pointable rendering — a tool that renders the
 * operation in that channel; without one the row is INVALID and owes an `n/a`
 * with a reason. `catalog.test.ts` checks it against the declared tool names.
 *
 * The `cli` cells say `direct` because M11 renders the whole catalog as CLI
 * commands. Parity there is OPERATIONAL, not nominal: five XML-tag reader
 * commands may front one `get_entities` operation, exactly as MCP fronts it with
 * one tool and a `select` parameter. Note the CLI's own migration to
 * server-delegating execution is a later tier — the cell describes the contract,
 * and the command's execution mode is a separate property of L14.
 *
 * ## A cell states the CONTRACT, not the current build
 *
 * Two places where this release's code does not yet meet the declaration, both
 * deliberate and both flagged rather than papered over by weakening the cell:
 *
 *   - `cli` — the `c4s` process still reads SQLite directly and renders these as
 *     local commands. Converting it to a server-delegating HTTP client is a
 *     later tier of this same brief.
 *   - `search_pages` in `rest` — `GET /api/pages/:rootId/search` is NOT a
 *     faithful rendering. It matches on page PATH as well as content
 *     (`matchesPath`) and returns `{path, line, snippet, matchesPath}`, where
 *     the core operation searches content only and answers with ranked
 *     `{kind, anchor|path, line, fragment, score}` hits. Routing the existing
 *     endpoint at the core would silently drop path matching from the UI's page
 *     finder, so it was left alone; the release's claim that these three gain
 *     paging "without losing anything" does not hold for this one. Raised as a
 *     patch against the brief.
 */

import { z } from 'zod';
import { MAX_ANCHORS_PER_CALL } from '../discovery/budget.js';
import { PATCH_KINDS } from '../../core/briefs/types.js';
import { REASONING_LEVELS } from '../../core/agent/models.js';
import { CATALOG, HUMAN_DECISION_TAG, direct, na, via, type ContentInputMode, type OperationDeclaration } from './catalog.js';
import { HUMAN_DECISION_OPERATIONS } from './human-decision.js';
import { OPERATION_RULES } from './operation-rules.js';
import { OPERATION_CELLS } from './operation-cells.js';
import { ACCESS_DENIED, PLAN_MODE_DELEGATION_DENIED } from './error-codes.js';
import { RUN_REMOTE_ERROR_CODES } from '../runs/run-remote.js';
import { RUN_REMOTE_INPUT_SCHEMA, RUN_REMOTE_SUMMARY } from '../runs/run-remote-schema.js';
import { GET_RUN_ERROR_CODES, RUN_READ_ERROR_CODES } from '../runs/run-read.js';
import { CANCEL_RUN_SUMMARY, GET_RUN_SUMMARY, RUN_ID_INPUT_SCHEMA } from '../runs/run-read-schema.js';
import { LIST_RUNS_ERROR_CODES } from '../runs/run-list.js';
import * as CODE from '../code-root/code-tools-schema.js';
import * as CODE_WRITE from '../implementations/code-write-schema.js';
import {
  GET_COMMAND_OUTPUT_ERROR_CODES,
  GET_COMMAND_OUTPUT_INPUT_SCHEMA,
  GET_COMMAND_OUTPUT_SUMMARY,
} from '../implementations/command-output-schema.js';
import * as WFD from '../workflow-description/workflow-description-tools-schema.js';
import { LIST_WORKFLOWS_ERROR_CODES, LIST_WORKFLOWS_SUMMARY } from '../workflows/list-schema.js';
import { LIST_WORKFLOW_NODE_TYPES_ERROR_CODES, LIST_WORKFLOW_NODE_TYPES_SUMMARY } from '../workflows/node-types-projection-schema.js';
import * as WFT from '../workflow-templates/templates-schema.js';
import {
  RUN_WORKFLOW_ERROR_CODES,
  RUN_WORKFLOW_INPUT_SCHEMA,
  RUN_WORKFLOW_SUMMARY,
  STOP_WORKFLOW_ERROR_CODES,
  STOP_WORKFLOW_INPUT_SCHEMA,
  STOP_WORKFLOW_SUMMARY,
  GET_RUN_DIFF_ERROR_CODES,
  GET_RUN_DIFF_INPUT_SCHEMA,
  GET_RUN_DIFF_SUMMARY,
  GET_MY_STEP_ERROR_CODES,
  GET_MY_STEP_SUMMARY,
  GET_RUN_INPUT_ERROR_CODES,
  GET_RUN_INPUT_INPUT_SCHEMA,
  GET_RUN_INPUT_SUMMARY,
  GET_RUN_OVERVIEW_ERROR_CODES,
  GET_RUN_OVERVIEW_INPUT_SCHEMA,
  GET_RUN_OVERVIEW_SUMMARY,
  SUBMIT_RESULT_ERROR_CODES,
  SUBMIT_RESULT_INPUT_SCHEMA,
  SUBMIT_RESULT_SUMMARY,
  VALIDATE_RESULT_ERROR_CODES,
  VALIDATE_RESULT_INPUT_SCHEMA,
  VALIDATE_RESULT_SUMMARY,
} from '../workflows/operation-schema.js';

/**
 * 2.1.26 — every row is registered with its record's `reguly` (`rules`), from
 * {@link OPERATION_RULES}: the citation list is a field of the record like the
 * others, kept as one table because it is the same handful of identifiers on
 * every row. A row the table has no entry for (a plugin row the window carries
 * no record for) is registered without `rules`.
 *
 * 2.2.8 (L3 `g8adono9`, brief §4.2) — a host row takes its record's
 * `przedmiot`, `dzialanie`, `cele` and `towarzyszy` from
 * {@link OPERATION_CELLS} and states none of them itself: a host row without
 * an entry there, or one that spells any of the four inline, is refused, so
 * the table is their only source. A plugin row (`contributedBy: 'plugin'`)
 * declares its own action and has no entry.
 */
type HostRowField = 'przedmiot' | 'dzialanie' | 'cele' | 'towarzyszy';
type RowDeclaration = Omit<OperationDeclaration, HostRowField> & Partial<Pick<OperationDeclaration, HostRowField>>;

function registerRow(op: RowDeclaration): OperationDeclaration {
  const rules = op.rules ?? OPERATION_RULES[op.name];
  // 2.1.67 — the record's `decyzja-czlowieka` tag (M43 `rp99fpc1`), from {@link HUMAN_DECISION_OPERATIONS}.
  const tags = op.tags ?? (Object.hasOwn(HUMAN_DECISION_OPERATIONS, op.name) ? [HUMAN_DECISION_TAG] : undefined);
  let cellFields: Pick<OperationDeclaration, HostRowField>;
  if (op.contributedBy === 'plugin') {
    cellFields = {
      ...(op.przedmiot !== undefined ? { przedmiot: op.przedmiot } : {}),
      ...(op.dzialanie !== undefined ? { dzialanie: op.dzialanie } : {}),
      cele: op.cele ?? [],
      towarzyszy: op.towarzyszy ?? null,
    };
  } else {
    const inline = (['przedmiot', 'dzialanie', 'cele', 'towarzyszy'] as const).filter((f) => op[f] !== undefined);
    if (inline.length > 0) {
      throw new Error(`host row '${op.name}' states ${inline.join(', ')} inline — they come from OPERATION_CELLS`);
    }
    const cell = Object.hasOwn(OPERATION_CELLS, op.name) ? OPERATION_CELLS[op.name] : undefined;
    if (cell === undefined) {
      throw new Error(`host row '${op.name}' has no entry in OPERATION_CELLS (przedmiot, dzialanie, cele, towarzyszy)`);
    }
    cellFields = { przedmiot: cell.przedmiot, dzialanie: cell.dzialanie, cele: cell.cele, towarzyszy: cell.towarzyszy };
  }
  return CATALOG.register({ ...op, ...cellFields, ...(rules ? { rules } : {}), ...(tags ? { tags } : {}) });
}

/**
 * The field projection, on the operations that return whole records.
 *
 * 0.2.22 — this replaces `viewParam`, and the difference is who decides. A view
 * was a shape the TYPE declared and the caller picked from; a projection is a
 * shape the CALLER states and the host computes from the schema. Which is why
 * the parameter appears on `get_entities` alone: the discovery operations
 * (`list_entities`, `search_entities`) have frozen rows, and page operations
 * have no logical schema to project from at all.
 */
const selectParam = {
  select: z
    .array(z.string())
    .optional()
    .describe(
      'Top-level field names to return, plus slug/title/tags always. Omit for every field except ' +
        'content-bearing ones; [] for the identity skeleton alone.',
    ),
};

/** Shared paging vocabulary — same names in every channel. */
const paging = {
  limit: z.number().int().positive().optional(),
  offset: z.number().int().nonnegative().optional(),
};

/**
 * 2.2.10 (M36 `0htz88vj`, `9ughe5kw`) — the seven parameters of the artifact
 * read contract, the same on every `get_<kind>` row: `range` (one window or a
 * list of 1…`MAX_ANCHORS_PER_CALL` windows, 1-based and inclusive over the
 * whole file, `offset` only from a `truncationHint`), the view (`stat` for the
 * outline, `query` / `regex` for the hits, the hit list paged by `limit` /
 * `offset`) and the version guard `hash`.
 */
const artifactReadWindow = z.object({
  start: z.number().int().positive(),
  end: z.number().int().positive(),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Character position on the window\'s first line — take it only from a truncationHint.'),
});
const artifactReadContractInput = {
  range: z
    .union([artifactReadWindow, z.array(artifactReadWindow).min(1).max(MAX_ANCHORS_PER_CALL)])
    .optional()
    .describe(
      `Scope of the read: one window { start, end, offset? } or a list of 1 to ${MAX_ANCHORS_PER_CALL} windows, 1-based and inclusive, counted over the whole file with its frontmatter. It narrows every view. Omit for the whole file.`,
    ),
  stat: z.boolean().optional().describe('true — the outline view: headings with their line ranges, no content.'),
  query: z.string().optional().describe('The hits view: a case-insensitive literal matched per line. Not together with stat or regex.'),
  regex: z.string().optional().describe('The hits view: a regular expression matched per line. Not together with stat or query.'),
  limit: z.number().int().positive().optional().describe('Page size of the hit list.'),
  offset: z.number().int().nonnegative().optional().describe('Offset of the hit list — take the next one from truncationHint.'),
  hash: z
    .string()
    .optional()
    .describe('Version guard: the hash of the whole file as last read. A mismatch is CONTENT_CHANGED with the current hash.'),
};

/**
 * The error codes a read operation's row declares are the record's `kodyBledow`
 * — and nothing else (2.1.26, M39 `m3s1nq7s`).
 *
 * `kodyBledow` does not declare a taxonomy of its own: it CHOOSES from the one
 * that stands (`7dad4wt0`), and the subset is the codes the operation actually
 * answers with, not the ones its address would suggest. A missing entity in
 * `get_entities` is an item with an empty record, not a refusal; a read that does
 * not pass the freshness gate (`discovery/index.ts`) does not answer
 * `INDEX_STALE`; `overview` answers with no code at all (`n/d`). So the rows
 * below each carry their own list rather than a shared base plus extras — a
 * shared base declared `INDEX_STALE` on `get_page` and `INVALID_TYPE` on
 * `list_pages`, which neither can raise.
 *
 * History that still holds: `INVALID_VIEW` and `SERIALIZER_THREW` left the
 * taxonomy in 0.2.22/0.2.23; `INDEX_NOT_MATERIALIZED` is in the catalogue but no
 * operation returns it (the server builds the projection before it serves; a
 * caller without a server gets `SERVER_NOT_RUNNING` from the CLI); and 2.1.26
 * removed `AMBIGUOUS_ENTITY` / `AMBIGUOUS_PAGE` — ambiguity has no code.
 *
 * `READ_CODES` survives only as the base of `get_field_content`, whose record
 * keeps exactly that set plus its own code; the two search rows (2.1.26) list
 * their records' codes like the others.
 */
const READ_CODES = [
  'INVALID_TYPE',
  'INVALID_ARGUMENT',
  'INDEX_STALE',
] as const;

/** All four channels render it themselves — the M39 parity shape. */
const fullParity = () => ({
  internal: direct(),
  cli: direct(),
  mcp: direct(),
  rest: direct(),
});

/**
 * 2.1.43 — the `cli` cell of operations no `c4s` command renders. The reasons are
 * the records' `powody.cli`, verbatim (backticks and Polish characters included):
 * the catalog test compares them literally.
 */
const CLI_NA_ENTITY = 'Komendy nie zaprojektowano: generyczne komendy encji `c4s` są wyłącznie odczytem.';
const CLI_NA_PAGES = 'Komendy nie zaprojektowano: rejestr komend `c4s` nie ma kontrybucji zapisu stron.';
const CLI_NA_TAGS = 'Komendy nie zaprojektowano: rejestr komend `c4s` nie ma kontrybucji zapisu tagów.';
const CLI_NA_BRIEF = 'Komendy nie zaprojektowano: komendy briefu tworzą, czytają i oznaczają brief, ale go nie edytują.';
const CLI_NA_SECTION = 'Komendy punktowej edycji sekcji nie zaprojektowano; rejestr komend jej nie zna.';
const CLI_NA_PROJ = "Komendy nie zaprojektowano; `c4s list-workspaces` czyta rejestr workspace'ów, a nie listę projektów serwera.";
const CLI_NA_ABORT = 'Komendy nie zaprojektowano: przerwanie tury z terminala nie ma kontrybucji w rejestrze komend.';

/**
 * 2.1.121 (M12 `ecawzsbr`) — the `mcp` cell of the brief operations that lost
 * their threadless `brief-tools-*-explicit` rendering. The records' `powody.mcp`,
 * verbatim.
 */
const MCP_NA_BRIEF = 'projekt z briefami nie ma powierzchni zewnętrznej MCP: ta wymaga stron, których projekt codebase nie ma';

/** A read operation of the M39 core: project scope, direct, no side effects, idempotent. */
function coreRead(
  name: string,
  summary: string,
  inputSchema: z.ZodRawShape,
  errorCodes: readonly string[],
): RowDeclaration {
  return {
    name,
    summary,
    scope: 'project',
    mediation: 'direct',
    inputSchema,
    errorCodes,
    sideEffects: ['none'],
    idempotent: true,
    channels: fullParity(),
  };
}

/**
 * 2.1.9 (M52, entity `spec-skill-tools-update-skill-file`) — the input of
 * `update_skill_file`, declared ONCE: the catalog row below and the `internal`
 * rendering (`mcp/spec-skill-tools.ts`) both take this shape, so the one channel
 * that renders the operation cannot drift from its row. Parameter descriptions
 * are the entity's, verbatim.
 */
export const UPDATE_SKILL_FILE_INPUT = {
  slug: z.string().describe('Slug of the skill package to write — the package directory name.'),
  file: z
    .string()
    .optional()
    .describe('Package-relative POSIX path of the file to write. No absolute path, no `..`.'),
  content: z
    .string()
    .optional()
    .describe('The whole new content of the file. Pass exactly one of `content` and `textEdits`.'),
  textEdits: z
    .array(
      z.object({
        find: z.string().min(1),
        replaceWith: z.string(),
        expectedMatches: z.union([z.number().int().min(1), z.literal('all')]).optional(),
      }),
    )
    .min(1)
    .optional()
    .describe(
      'Literal substitutions, each { find, replaceWith, expectedMatches }: `find` is matched byte for byte, `expectedMatches` defaults to exactly 1. Pass exactly one of `content` and `textEdits`.',
    ),
  expectedHash: z
    .string()
    .describe('The file\'s `hash` as you last read it with load_skill_file. Pass "" when the file must not exist yet.'),
};

let seeded = false;

/**
 * Idempotent — the process-wide {@link CATALOG} is seeded once, but the server
 * builds a `ProjectContext` per project and tests build several per file.
 */
export function registerCoreOperations(): void {
  if (seeded) return;
  seeded = true;

  // ── M39 read core (15) ────────────────────────────────────────────────────
  //
  // 2.1.26 — each row below matches its `spec-operation` record (`overview`,
  // `describe-types`, `list-pages`, `get-page-outline`, `get-sections`,
  // `get-page`, `list-entities`, `get-entities`, `list-tags`, `find-references`,
  // `check-consistency`, `resolve-identity`): `errorCodes` is the record's
  // `kodyBledow`, each code once, a channel `n/a` carries the record's `powody`
  // entry, and `renderings` is its `narzedzia`.

  registerRow({
    ...coreRead('overview', 'Entry point to a specification: page roots with their properties, active entity types with counts and payload versions, tag count, claude4spec version.', {}, []),
    channels: {
      ...fullParity(),
      // 0.2.92 — a decision, not a backlog item: the built-in agent's prompt
      // carries all of it statically, and the one part that goes stale mid-turn
      // has its own operation.
      internal: na(
        "kanał wewnętrzny nie ma renderowania tej operacji i nie potrzebuje go: prompt niesie rooty, aktywne typy i tooling statycznie, a liczności rekordów odświeża `list_entities({ mode: 'count' })`",
      ),
    },
    renderings: { mcp: ['c4s-reader.overview'] },
  });

  registerRow({
    // The summary deliberately says "activation set" rather than naming the
    // config field: an architecture gate asserts that only the plugin host reads
    // `config.entities`, and it greps string literals too.
    ...coreRead('describe_types', "Schemas of the active entity types. Without a type argument, all of them; a type outside the project's activation set is INVALID_TYPE, never a silent fallback.", {
      types: z.array(z.string()).optional().describe('Restrict to these type ids. Omit for every active type.'),
    }, ['INVALID_TYPE']),
    /**
     * Two renderings in `mcp` under two names and two contracts — the record says
     * so, and it is not drift: the external reader's own `describe_types`, and
     * `entity-tools`' `describe_entity_type`, which is also the `internal` one.
     */
    renderings: {
      internal: ['entity-tools.describe_entity_type'],
      mcp: ['c4s-reader.describe_types', 'entity-tools.describe_entity_type'],
    },
  });

  registerRow({
    ...coreRead('list_pages', 'Pages of one root. A page\'s identity is (rootId, relPath), so the root is part of the address, not a filter.', {
      rootId: z.string(),
      ...paging,
    }, ['INVALID_ARGUMENT']),
    renderings: { internal: ['reference-tools.list_pages'], mcp: ['c4s-reader.list_pages'] },
  });

  /**
   * 0.2.59 — `get_page_outline` replaces `list_sections`, and it is one of the M39
   * reads that does NOT declare four-channel parity.
   *
   * Declared through the object literal rather than `coreRead`, because `coreRead`
   * hard-codes `fullParity()` and this operation's `rest` cell is `n/a` with a
   * recorded reason. The reason is semantic, not a backlog item: `GET /api/sections`
   * is NOT a rendering of this operation — without `pagePath` it answers a flat
   * global list across every page, feeding the editor's fuzzy autocomplete, and the
   * outline has no such mode and will not get one, being keyed by ONE page. That
   * route stays M06's own semantics rather than becoming a transport over the core.
   */
  registerRow({
    name: 'get_page_outline',
    summary:
      "One page's headings as a TREE in document order — a table of contents. Keyed by (rootId, path) alone: no `by` discriminator, no anchor variant, no fuzzy `query`, no limit/offset, no depth cap. Each node carries `anchor`, `heading`, `level` and the `size` of its body, with `children` present only when it has any; the envelope carries the file `hash` that `update_sections` takes as `expectedHash`. It emits no content — bodies come from `get_sections`.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      rootId: z.string(),
      path: z.string(),
    },
    /**
     * No `...paging`, and that absence is the declaration.
     *
     * This is the THIRD category of exemption from the rule that every operation
     * returning a list paginates, beside "bounded by construction" (`overview`,
     * `describe_types`, whose valve is a projection) and "fetch by key"
     * (`get_entities`, `get_sections`, whose valve is an input-length cap plus the
     * budget). A response keyed by ONE resource has the budget and nothing else:
     * there is no narrowing parameter to offer, because a window into a tree yields
     * nodes whose parents are absent. Which category an operation falls into has to
     * be decidable from its declaration alone, without reading the implementation —
     * so it is decidable from right here.
     */
    errorCodes: ['PAGE_NOT_FOUND', 'INVALID_ARGUMENT', 'INDEX_STALE'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: direct(),
      mcp: direct(),
      rest: na(
        '`GET /api/sections` nie jest renderowaniem tej operacji: bez `pagePath` zwraca płaską listę globalną przez wszystkie strony, a outline jest z definicji kluczowany jedną stroną. Doprowadzenie trasy do parytetu jest osobną zmianą o własnym uzasadnieniu',
      ),
    },
    renderings: { internal: ['reference-tools.get_page_outline'], mcp: ['c4s-reader.get_page_outline'] },
  });

  registerRow({
    ...coreRead('get_sections', 'Content of several sections addressed by anchor, in ONE call. The singular `get_section` was removed without a transition period: N sections cost N model turns, which was not acceptable.', {
      anchors: z.array(z.string()).min(1),
      includeSubtree: z.boolean().optional(),
    }, ['SECTION_NOT_FOUND', 'PAGE_NOT_FOUND', 'INVALID_ARGUMENT', 'INDEX_STALE']),
    renderings: { internal: ['reference-tools.get_sections'], mcp: ['c4s-reader.get_sections'] },
  });

  {
    const getPage = coreRead(
      'get_page',
      'One WHOLE page addressed by (rootId, path), as a collection of sections: frontmatter and preamble are envelope fields, each section an item keyed by its anchor. Computed from the file, not the index, so it never answers INDEX_STALE. No line window (2.1.8): a cut read resumes through get_page_outline + get_sections. Replaced `resolve_page({ path })`, which took a relPath without its root.',
      {
        rootId: z.string(),
        path: z.string(),
      },
      ['PAGE_NOT_FOUND', 'INVALID_ARGUMENT'],
    );
    registerRow({
      ...getPage,
      channels: {
        ...getPage.channels,
        /**
         * 2.1.6 — the structured read has no REST rendering. `GET /api/pages/:rootId/*`
         * is M02's own raw read for the editor (DTO `page-detail`: the file byte for
         * byte plus its hash), not a transport over this operation.
         */
        rest: na(
          'odczyt pliku dla edytora należy do M02: `GET /api/pages/:rootId/*` wydaje surowy plik bajt w bajt z `hash`, a nie strukturę tej operacji, więc renderowaniem `get_page` nie jest',
        ),
      },
      renderings: { internal: ['reference-tools.get_page'], mcp: ['c4s-reader.get_page'] },
    });
  }

  /**
   * 2.1.26 — `search_pages` against its record: `kodyBledow` is INVALID_ARGUMENT,
   * INDEX_STALE and SEARCH_BUDGET_EXCEEDED. An unknown `rootId` is the core's
   * INVALID_ARGUMENT, so `ROOT_NOT_FOUND` left the row, and so did `INVALID_TYPE`
   * (no type in the address) and the second `INVALID_ARGUMENT` the shared base
   * plus extras produced. INDEX_STALE is any mark of the sections projection,
   * a search narrowed to one root included (the freshness gate checks the
   * projection without an artifact key).
   */
  registerRow({
    ...coreRead(
      'search_pages',
      'Search the prose of the pages by phrase (`query`) or regex (`regex`) — cross-root by default; `rootId` only NARROWS. A hit is a SECTION (a page only when the match falls outside every section — then `rootId` + `path` with the match count, no anchor and no line number, readable through `get_page`), carrying `matchCount`; matches are lines. Modes are a cost ladder: `count` (totals), `map` (identity rows, the DEFAULT), `hits` (adds `hunks[]` + `omittedChars`). Enumeration order is `(rootId, path, line_start)` with a declared tie-break, so a full `limit`/`offset` traversal returns each hit exactly once.',
      {
        rootId: z.string().optional(),
        query: z.string().optional(),
        regex: z.string().optional(),
        mode: z.enum(['count', 'map', 'hits']).optional(),
        pathInclude: z.string().optional(),
        pathExclude: z.string().optional(),
        anchors: z.array(z.string()).optional(),
        context: z.number().int().nonnegative().optional(),
        ...paging,
      },
      ['INVALID_ARGUMENT', 'INDEX_STALE', 'SEARCH_BUDGET_EXCEEDED'],
    ),
    renderings: { internal: ['reference-tools.search_pages'], mcp: ['c4s-reader.search_pages'] },
  });

  /**
   * 2.1.26 — `search_entities` against its record: `kodyBledow` is INVALID_TYPE,
   * INVALID_ARGUMENT, SEARCH_BUDGET_EXCEEDED and INDEX_STALE (the type marked in
   * the entity projection). The address is the query plus `type`; `filters`
   * narrows by the type's declared scalar fields exactly as on `list_entities`,
   * which is what the `internal` rendering forwards to the core.
   */
  registerRow({
    ...coreRead(
      'search_entities',
      'Search over one entity type by phrase (`query`) or regex (`regex`) — exactly one of the two. A hit is an ENTITY carrying `matchCount`; matches are occurrences, so an entity matched twice is one row with `matchCount: 2`. Modes are a cost ladder: `count` (totals), `map` (`{slug, title, matchCount}`, the DEFAULT, no entity content at all), `hits` (adds `hunks[]` + `omittedChars`). No mode carries a `score`: order is the contract instead — relevance under `query`, slug ascending under `regex`, both fully tie-broken. A hunk`s `field` is a legal `select` value for `get_entities` and never a content-bearing field, which stay outside both the scan scope and the evidence. Unlike `search_pages`, a pattern may cross a line: matching runs against the whole field value. Returns `searchedFields`, so an empty result is distinguishable from a field that was never searched.',
      {
        type: z.string(),
        query: z.string().optional(),
        regex: z.string().optional(),
        fields: z.array(z.string()).optional(),
        filters: z.record(z.string(), z.unknown()).optional(),
        mode: z.enum(['count', 'map', 'hits']).optional(),
        ...paging,
      },
      ['INVALID_TYPE', 'INVALID_ARGUMENT', 'SEARCH_BUDGET_EXCEEDED', 'INDEX_STALE'],
    ),
    renderings: { internal: ['entity-tools.search_entities'], mcp: ['c4s-reader.search_entities'] },
  });

  registerRow({
    ...coreRead('list_entities', 'Entities of one type, paged, narrowed by tags and by the type\'s own declared scalar fields, or only counted (`mode: count`). Rows are `{slug, title}` — discovery answers with keys; ask `get_entities` for content.', {
      type: z.string(),
      tags: z.array(z.string()).optional(),
      tagFilter: z.enum(['and', 'or']).optional().describe("How to combine `tags`. Default 'and'."),
      filters: z.record(z.string(), z.unknown()).optional(),
      mode: z.enum(['items', 'count']).optional(),
      ...paging,
    }, ['INVALID_TYPE', 'INVALID_ARGUMENT', 'INDEX_STALE']),
    renderings: { internal: ['entity-tools.list_entities'], mcp: ['c4s-reader.list_entities'] },
  });

  /**
   * A slug with no entity is an ITEM with an empty record, never a refusal — so
   * no `ENTITY_NOT_FOUND` here, and (2.1.26) no `AMBIGUOUS_ENTITY` either: the
   * type beside every slug is the key that does not admit ambiguity.
   */
  registerRow({
    ...coreRead('get_entities', 'Several entities of one type by slug, in ONE call. Width is the caller\'s: see `select`.', {
      type: z.string(),
      slugs: z.array(z.string()).min(1),
      ...selectParam,
    }, ['INVALID_TYPE', 'INVALID_ARGUMENT', 'INDEX_STALE']),
    renderings: { internal: ['entity-tools.get_entities'], mcp: ['c4s-reader.get_entities'] },
  });

  /**
   * 2.1.26 (M39 `v0fldrd8`, record `get-field-content`) — ONE generic core
   * operation, not a surface generated per type: a field enters its domain by
   * the `contentBearing` flag alone, so the number of these operations does not
   * depend on which plugins are installed. Codes are the record's
   * `kodyBledow` — `INVALID_TYPE`, `INVALID_ARGUMENT`, `INDEX_STALE` from the
   * read base plus `ENTITY_NOT_FOUND` — each declared once (`error-code-once`):
   * `INVALID_ARGUMENT` used to be listed a second time here.
   */
  registerRow({
    ...coreRead('get_field_content', 'The content of ONE content-bearing field, by (type, slug, field). Such a field is issued by no generic read; this is how it is fetched — on every channel, including the REST layer behind the UI.', {
      type: z.string(),
      slug: z.string(),
      field: z.string(),
    }, [...READ_CODES, 'ENTITY_NOT_FOUND']),
    // `narzedzia`: internal → `entity-tools-get-field-content`, mcp → `c4s-reader-get-field-content`.
    renderings: { internal: ['entity-tools.get_field_content'], mcp: ['c4s-reader.get_field_content'] },
  });

  registerRow({
    ...coreRead('list_tags', 'The tag registry, paged, optionally with usage counts.', {
      withCounts: z.boolean().optional(),
      minCount: z.number().int().nonnegative().optional(),
      coOccurringWith: z.string().optional(),
      ...paging,
    }, ['INVALID_ARGUMENT', 'INDEX_STALE']),
    renderings: { internal: ['reference-tools.list_tags'], mcp: ['c4s-reader.list_tags'] },
  });

  registerRow({
    ...coreRead('find_references', 'Who points at this entity, section or page. `includeTagMatches` additionally folds in dynamic `<tagged_list/>` matches, so one call answers both halves of "what breaks if I rename this".', {
      /**
       * Optional in the schema although every call needs it: a call WITHOUT
       * `target` must reach the core, whose `INVALID_ARGUMENT` lists the
       * variants — a schema refusal would answer with strictly less.
       */
      target: z.enum(['entity', 'section', 'page']).optional(),
      type: z.string().optional(),
      slug: z.string().optional(),
      anchor: z.string().optional(),
      rootId: z.string().optional(),
      path: z.string().optional(),
      includeTagMatches: z.boolean().optional().describe('Default false. Merges `<tagged_list/>` / `<tagged_list_mixed/>` matches into the result.'),
      ...paging,
      /**
       * Exactly what `discovery/ops/references.ts` can raise. This used to
       * declare `ENTITY_NOT_FOUND` and `MISSING_TARGET` on top, and neither is
       * reachable — a missing `target`, a missing page key and an unknown
       * `rootId` are all `INVALID_ARGUMENT`, an unknown entity type is
       * `INVALID_TYPE`, and a target nothing cites is a SUCCESS with
       * `total: 0`. Declaring a `*_NOT_FOUND` told an agent to expect an
       * error exactly where it gets an empty list.
       */
    }, ['INVALID_ARGUMENT', 'INVALID_TYPE', 'INDEX_STALE']),
    renderings: { internal: ['reference-tools.find_references'], mcp: ['c4s-reader.find_references'] },
  });

  /** Ungated (no freshness check), so no `INDEX_STALE`; an unknown `rule` is the one refusal. */
  registerRow({
    ...coreRead('check_consistency', 'M19 consistency rules over the specification. Read-only — the report fixes nothing. `summary` always carries FULL counts, so a truncated findings list stays visibly truncated.', {
      severity: z.enum(['error', 'warning']).optional(),
      rule: z.union([z.string(), z.number()]).optional(),
      limit: z.number().int().positive().optional(),
    }, ['INVALID_ARGUMENT']),
    renderings: { internal: ['reference-tools.check_consistency'], mcp: ['c4s-reader.check_consistency'] },
  });

  /**
   * 2.1.26 — ambiguity is not an error here, it is the answer: a phrase several
   * entities match comes back as a ranked candidate list with a `score` each.
   */
  registerRow({
    ...coreRead('resolve_identity', 'Candidates for a name/slug fragment ACROSS every active type, ranked with a score each — a cross-type facade over the per-type indexes, so the caller need not know the type before asking. An ambiguous phrase is answered with the candidates, never refused.', {
      query: z.string(),
      types: z.array(z.string()).optional(),
      limit: z.number().int().positive().optional(),
    }, ['INVALID_TYPE', 'INDEX_STALE']),
    renderings: { internal: ['entity-tools.resolve_identity'], mcp: ['c4s-reader.resolve_identity'] },
  });

  // ── M31 Workspace ─────────────────────────────────────────────────────────

  registerRow({
    name: 'list_projects',
    summary: 'Projects of the workspace: { workspace, projects: [{ id, name?, description? }] } — never a directory. A conscious navigational exception in a catalog otherwise about specification content — without it a project-scoped catalog is unreachable from outside.',
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {},
    // No pagination, no error codes: an unreadable config.json yields an entry
    // WITHOUT `name` rather than a failure. One bad project must not make the
    // workspace unlistable.
    errorCodes: [],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na(CLI_NA_PROJ),
      mcp: direct(),
      // 2.2.18 (endpoint `get-api-workspace-projects`): `GET /api/workspace/projects`
      // (`src/server/routes/workspace-projects.ts`) renders it on the same core,
      // `listProjects` — `{ data: ListProjectsResponse }`, outside the project prefix.
      rest: direct(),
    },
    // 2.1.26 — the record's `narzedzia`: one tool renders it in both agentic channels.
    renderings: { internal: ['workspace-tools.list_projects'], mcp: ['workspace-tools.list_projects'] },
  });

  // ── M37 Internal Skills Registry ─────────────────────────────────────────

  /**
   * 0.2.99 — the instruction exception. The subject of these two is not
   * specification content but the instruction governing how it is written (the
   * active writing style and its methodology). They are in the catalog because
   * without them the write operations are unusable CONVENTIONALLY from outside:
   * a caller can invoke them, but not invoke them correctly. The test is one
   * sentence — "can an outside caller use the catalog correctly without it?".
   *
   * Semantics in `services/skill-operations.ts`; every channel only wraps it.
   */
  // 2.2.8 (brief §4.4, record `list-skills`): an item of an exposed project passes
  // the access evaluation of the `skills:read` cell separately for each provider
  // entry (M52 `6evgp041`); the evaluation itself lands with the access model.
  registerRow({
    name: 'list_skills',
    summary: 'Skills of the project registry as { slug, description, origin, project? } rows (`origin` = the `source` of the winning entry; `project` only for origin project-exposed), plus the active writing style ({ slug, title } or null) reported beside them, never as a row. `contextType` narrows to the resolver set of that conversation type; omitted, it addresses the whole registry. An item of an exposed project is evaluated for `skills:read` separately for each provider entry.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      contextType: z
        .string()
        .optional()
        .describe("One of the values of this project's context type registry. Omit for the whole registry."),
    },
    errorCodes: ['INVALID_ARGUMENT'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      // Mounting is per-server: a `list_skills` tool on the turn's `skill-tools`
      // would appear in every value of the context-type registry at once, and the turn already has
      // the listing as the `<available_skills>` block before its first tool call.
      // 2.1.26 — the reason is the record's `powody.internal`, verbatim.
      internal: na(
        'tura dostaje listing jako blok `<available_skills>` promptu systemowego; montowanie MCP jest per serwer, więc narzędzie w tym kanale trafiłoby naraz do każdej wartości rejestru typów kontekstu',
      ),
      cli: direct(),
      mcp: direct(),
      rest: direct(),
    },
    // 2.1.26 — the record's `narzedzia`: the external reader's `list_skills` only.
    // 2.1.88 — the record names its renderings per channel: cli `list-skills`
    // (src/bin/c4s/commands/list-skills.ts), mcp `c4s-reader-list-skills`, rest
    // `get-api-skills` (routes/skills.ts). The catalog row carries MCP renderings only.
    renderings: { mcp: ['c4s-reader.list_skills'] },
  });

  registerRow({
    name: 'load_skill_file',
    summary: 'Open a skill of the project registry (SKILL.md in the form its source serves it, the entry\'s `source`, `hash` from a writable source, and the manifest of the package files — cut to the source\'s manifest limit if it declares one) or read one package subfile by (slug, file). Serves the precedence winner of the whole registry, not a context-filtered subset; never a disk path. A slug the registry does not resolve is refused with its reason.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      slug: z.string().describe('Skill slug from the registry (as returned by list_skills).'),
      file: z
        .string()
        .optional()
        .describe('Package-relative POSIX path from the manifest. Defaults to "SKILL.md".'),
    },
    errorCodes: ['SKILL_NOT_FOUND', 'SKILL_FILE_NOT_FOUND', 'NOT_TEXT', 'INVALID_ARGUMENT'],
    sideEffects: ['none'],
    idempotent: true,
    channels: fullParity(),
    // 2.1.26 — the record's `narzedzia`: the turn's `skill-tools` (internal) and the
    // external reader (mcp), both built by `buildSkillToolsServer`.
    renderings: { internal: ['skill-tools.load_skill_file'], mcp: ['c4s-reader.load_skill_file'] },
  });

  // ── M52 Spec Skills (2.1.9) ──────────────────────────────────────────────

  /**
   * 2.1.9 — `update_skill_file`, sheet `katalog-operacji-m52` row 2. Admitted by
   * the BASIC test of M43 `l3admit0`, not by the instruction exception: its
   * subject is a file of the project's `skills` root, i.e. specification content
   * (reading instructions stays under the instruction exception).
   *
   * The sheet's columns this declaration has no field for are honoured by the
   * implementation (`services/skill-write.ts`) and stated here so the row reads
   * whole: addressing `(slug, file)`; guard REQUIRED (`expectedHash`, `""`
   * creates a file that must not exist); multiplicity single-target — one
   * package file, header validation concerns a single `SKILL.md`; rules
   * `echo-free` (the answer carries the address and the new hash, never the
   * file), `error-code-once`, `literal-match`, `match-count-declared`,
   * `edit-set-not-procedure`, `diff-field-names`; WITHOUT
   * `replacements-returned` (the answer carries no substitution count) and
   * WITHOUT `operation-only-write` (a write by the built-in file tools into the
   * `skills` root is accepted and versioned).
   *
   * `SKILL_READ_ONLY`: a slug outside the project's `skills` root that the
   * registry resolves to an exposed project (`project-exposed` winner) is refused
   * as read-only, pointing at `ask` on the provider (`SkillWriteDeps.readOnlyReason`,
   * wired in the project context).
   */
  registerRow({
    name: 'update_skill_file',
    summary:
      'Write one file of a skill package of the current project, addressed by (slug, file) with `file` defaulting to SKILL.md, through the project\'s `skills` root. Exactly one of `content` (the whole new file) and `textEdits` (literal substitutions). `expectedHash` is REQUIRED: the file\'s current hash, or "" to create a file that must not exist yet; any other mismatch is PAGE_CONFLICT. A SKILL.md left without a non-empty `description` in its frontmatter is refused. Answers { slug, file, hash }.',
    scope: 'project',
    mediation: 'agent-mediated',
    inputSchema: UPDATE_SKILL_FILE_INPUT,
    errorCodes: ['SKILL_READ_ONLY', 'INVALID_ARGUMENT', 'PAGE_CONFLICT', 'FIND_NOT_FOUND', 'MATCH_COUNT_MISMATCH'],
    sideEffects: ['file'],
    contentInput: 'literal+diff',
    idempotent: true,
    // 2.1.26 — the `n/a` reasons are the record's `powody`, verbatim.
    channels: {
      internal: direct(),
      cli: na('zapis skilli z zewnątrz poza v1'),
      mcp: na('zapis skilli z zewnątrz poza v1'),
      rest: na('człowiek pisze trasami zapisu stron przez fasadę korzenia `skills`'),
    },
    renderings: { internal: ['spec-skill-tools.update_skill_file'] },
  });

  /**
   * 2.1.9 — `fork_writing_style`, sheet `katalog-operacji-m52` row 3: a local copy
   * of a writing style that comes from a plugin (2.1.17: any such style, not only
   * the active one). Human-mediated — an
   * action of the `#skills` settings card ("Fork writing style locally"), so it is
   * rendered on `rest` alone (`POST /api/spec-skills/style-forks`).
   *
   * The sheet's columns without a field here, honoured by the implementation
   * (`services/style-fork.ts`): addressing by the slug of a writing style from a
   * plugin — any, not only the active one; the operation never checks it against
   * `config.writingStyle`; content description `n/d` (nothing is sent — the
   * package is copied); guard `n/d` — an existing package of that slug is a
   * refusal (`SKILL_ALREADY_EXISTS`), never an overwrite; single-target (one
   * style per call); rules `echo-free` (the
   * answer is the copy's address, never its content), `error-code-once`.
   * `INVALID_ARGUMENT` also covers a style that does not come from a plugin.
   * `config.writingStyle` is never changed.
   */
  registerRow({
    name: 'fork_writing_style',
    summary:
      'Copy the package of a writing style that comes from a plugin — any such style, named by its slug, not only the active one — into a package of the same slug in the project\'s `skills` root. The slug is not compared with `config.writingStyle`, which stays unchanged. The copy records its origin as `forkedFrom: plugin:<slug>` in its SKILL.md frontmatter and carries no `compatVersion`, whatever the plugin style declares. An existing package of that slug is refused, never overwritten. Answers { slug, path }.',
    scope: 'project',
    mediation: 'human-mediated',
    inputSchema: {
      slug: z
        .string()
        .describe(
          'Slug of the writing style from a plugin to copy; the local package gets the same slug. It need not equal `config.writingStyle` — the operation does not compare it with the active style.',
        ),
    },
    errorCodes: ['SKILL_NOT_FOUND', 'SKILL_ALREADY_EXISTS', 'INVALID_ARGUMENT'],
    sideEffects: ['file', 'ui-notify'],
    contentInput: 'n/a',
    idempotent: false,
    // 2.1.26 — the `n/a` reasons are the record's `powody`, verbatim.
    channels: {
      internal: na('akcja karty ustawień'),
      cli: na('akcja karty ustawień'),
      mcp: na('akcja karty ustawień'),
      rest: direct(),
    },
  });

  /**
   * 2.1.9 — `list_exposed_projects`, sheet `katalog-operacji-m52` row 4: the
   * projects of the workspace exposed as a skill, with the status of the current
   * project's access entries with `skills:read` (`ok` / `unavailable`, 2.2.8).
   * Workspace-scoped (its subject is the workspace's projects), addressed by the
   * current project (whose relation it reports). It feeds only the `#skills` settings card,
   * so it is rendered on `rest` alone. Read: no guard, no error code of its own
   * (`n/d`), `echo-free`, `error-code-once`; single-target — the workspace list
   * is one answer, no paging: it is short by nature, and an incomplete one would
   * be useless for choosing attachments.
   */
  registerRow({
    name: 'list_exposed_projects',
    summary:
      'Projects of the workspace exposed as a skill, seen from the current project: one row per project id with the provider\'s skill name, description and type, whether the current project\'s access entry toward it allows skills:read (`uses`), and the status — ok, or unavailable for an entry with skills:read whose target is outside the workspace, not ready, without skill-exposure or without skill.name / skill.description (named by the target id). The current project has no row.',
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {},
    errorCodes: [],
    sideEffects: ['none'],
    idempotent: true,
    // 2.1.26 — the `n/a` reasons are the record's `powody`, verbatim.
    channels: {
      internal: na('zasila wyłącznie kartę ustawień'),
      cli: na('zasila wyłącznie kartę ustawień'),
      mcp: na('zasila wyłącznie kartę ustawień'),
      rest: direct(),
    },
  });

  // M22 External Skills contributes no catalog operation (2.2.43, M22 `m22mcp00`):
  // the ZIP and `c4s install-skills` hand the FileSet to a consumer that writes it
  // into a foreign code repo, so their subject lies outside the specification.

  // ── M23 Patches ───────────────────────────────────────────────────────────

  /**
   * 2.2.47 (spec-operation `create-patch`, M23 `yp20j51v`): a new patch carries
   * `state: pending` and the derived `applied: false` in its frontmatter — the
   * writers (`core/briefs/create-patch.ts`, `services/patch-write.ts`) do it.
   */
  registerRow({
    name: 'create_patch',
    summary:
      'File a patch against a release of this specification: which release, what class of deviation, what drifted. Takes the INTENT, not a finished file — the server writes it, with `state: pending` and the derived `applied: false`.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      // 2.1.121 (M23 `m23rel01`): `release` (a release NAME) replaces `brief`.
      release: z.string().describe('Name of the release of this specification the implementation read. No such release is RELEASE_NOT_FOUND.'),
      desc: z.string().min(1).describe('Short description of the drift. Drives the descriptive part of the file name and the body heading.'),
      patchKind: z.enum(PATCH_KINDS).optional().describe('Default `drift`.'),
      body: z.string().describe('The patch body — what drifted and what the spec author should consider.'),
      createdBy: z.string().optional().describe('Reporter identity. Defaults to the calling channel.'),
    },
    // 2.1.121 — the record's `kodyBledow`: `SPEC_PROJECT_UNAVAILABLE` is the
    // `internal` rendering's, which addresses a declared spec project.
    // 2.2.8 (brief §4.4): `SPEC_PROJECT_NOT_DECLARED` is gone from the record —
    // a spec project the relation does not enable is the access evaluation's
    // `ACCESS_DENIED` (M77 `3wkpfj2n`, brief §2.5).
    errorCodes: ['RELEASE_NOT_FOUND', 'SPEC_PROJECT_UNAVAILABLE', 'VALIDATION', 'PATCH_WRITE_FAILED', ACCESS_DENIED],
    // 2.1.26 — the `create-patch` record's `efekty`: the in-band M42 chain
    // (`writePatchRecord`) ends in the frontmatter indexer's `patches:changed`.
    sideEffects: ['file', 'db', 'ui-notify'],
    /**
     * 0.2.37 — `literal`, and a differential mode is not merely absent here, it
     * is out of the question. A patch PROPOSES A NEW ARTEFACT; the server
     * authors the file. There is no prior text for a `find` to match, so the
     * question the field asks has only one answer this operation can give.
     */
    contentInput: 'literal',
    // Two filings of the same drift produce two files with different names (M23 `hshupdgo`).
    idempotent: false,
    channels: {
      // 2.1.121 (M23 `m23mcp01`): producers in `cli` (and REST under it) and in
      // `internal` — the builder of a brief implementation in a Codebase project,
      // through `implementation-tools · create_patch`, addressing a declared spec
      // project. The `mcp` reason is the record's, verbatim.
      internal: direct(),
      cli: direct(),
      mcp: na('zgłoszenie odchylenia ma producentów w kanałach `cli` i `internal`; klient kanału `mcp` nie implementuje briefu'),
      rest: direct(),
    },
    renderings: { internal: ['implementation-tools.create_patch'] },
  });

  /**
   * 2.1.4 — the patch thread's read. `internal` is `direct` now (it was `n/a`:
   * the body used to ride in the system prompt); the prompt carries only the
   * patch's address and frontmatter. Rendered by `patch-tools`, mounted only for
   * `context_type='patch'`, where `path` defaults to `chat_thread.patch_path`.
   *
   * `dzialanie: 'read'` (class `read`, not `brief`): the patch profile does
   * not admit `brief`, and a `brief` row here would make the gate drop the
   * thread's own tool.
   */
  registerRow({
    name: 'get_patch',
    summary:
      'Returns the caller the header of one patch and, per the artifact read contract, its content, outline or hits.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      // 2.1.193 (M23 `m23mcp01`): M23 declares thread isolation — `path` is absent
      // from the internal rendering (`OWNER_THREAD_ISOLATION.patch`).
      path: z.string().optional().describe('Patch path relative to the patches root (.claude4spec/patches). Required on every external channel; absent from the internal rendering (isolation).'),
      // 2.2.10 (spec-operation `get-patch`, M36 `0htz88vj`) — the seven
      // parameters of the artifact read contract; the payload is the header,
      // one view and `truncated` — never `body` or `content`.
      ...artifactReadContractInput,
    },
    /**
     * 2.2.47 (spec-operation `get-patch`) — the header's `frontmatter` carries
     * `patch_kind`, the RESOLVED `state` (the kind contract's resolver),
     * `rejected_reason` only under `rejected`, and `brief`; `applied` is no
     * longer part of the declared shape.
     *
     * 2.2.10 — the `get-patch` record's four codes: PATCH_NOT_FOUND for an
     * unknown path, INVALID_ARGUMENT and CONTENT_CHANGED cited from the artifact
     * read contract (M36 `0htz88vj`, `7ssg1zgg`), PATCH_INVALID_FRONTMATTER for
     * a file in the patches root whose frontmatter does not mark a patch
     * (`PatchService.getPatch`).
     */
    errorCodes: ['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'CONTENT_CHANGED', 'PATCH_INVALID_FRONTMATTER'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      // 2.1.26 — the record's `powody`, verbatim. 2.1.48: `rest` is direct, rendered
      // by the artifact detail route with `view=operation`
      // (GET /api/artifacts/patch/<path>?view=operation) — no reason, no `via`.
      cli: na('żadna komenda `c4s` nie renderuje jeszcze odczytu patcha'),
      mcp: na('odczyt patcha istnieje dla wątku, który ten patch stosuje; kanał `mcp` nie ma wątku zakotwiczonego w patchu'),
      rest: direct(),
    },
    // 2.1.26 — the record's `narzedzia`: `patch-tools-get-patch` (internal).
    renderings: { internal: ['patch-tools.get_patch'] },
  });

  /**
   * 2.1.4 — the patch thread's declaration that the patch is folded into the
   * spec. 2.2.47 (spec-operation `mark-patch-applied`, M23 `z0xgexf6`): it
   * writes `state: applied` and the derived `applied: true`; from the agent
   * channel only `pending → applied` — a patch already `applied` is a repeat
   * (no file write, no event), a `rejected` one is PATCH_TRANSITION_DENIED, and
   * `applied: false` stays INVALID_ARGUMENT. The check and the write are one
   * critical section under the per-path lock shared with the generic
   * frontmatter route, so a race is decided by the order of the calls. The
   * answer is `{ path, state }` (breaking: it was `{ path, applied: true }`).
   */
  registerRow({
    name: 'mark_patch_applied',
    summary:
      'Declare a patch applied to the specification: sets `state: applied`. Only `pending → applied` from the agent channel — a rejected patch is PATCH_TRANSITION_DENIED and `applied: false` is INVALID_ARGUMENT; the user changes the state in the UI. Idempotent: a repeat writes nothing. Returns `{ path, state }`.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      applied: z.boolean().describe('Only true is accepted from the agent channel.'),
      path: z.string().optional().describe('Patch path relative to the patches root (.claude4spec/patches). Required on every external channel; absent from the internal rendering (isolation).'),
    },
    // 2.1.26 — the `mark-patch-applied` record's codes; PATCH_INVALID_FRONTMATTER
    // comes from the shared loader (`getPatch`) on a file that is not a patch.
    // 2.2.47: + PATCH_TRANSITION_DENIED (apply on `rejected`) and
    // INVALID_FIELD_VALUE (the kind contract's header check of the write).
    errorCodes: ['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'PATCH_INVALID_FRONTMATTER', 'PATCH_TRANSITION_DENIED', 'INVALID_FIELD_VALUE'],
    // 2.1.102 (M36 `m10appl1`) — the record's `efekty` lose `db`: the write
    // touches only the frontmatter, so it adds no row to the patch's version
    // history (the `patches` axis is content-only).
    sideEffects: ['file', 'ui-notify'],
    contentInput: 'n/a',
    idempotent: true,
    channels: {
      internal: direct(),
      // 2.1.26 — the record's `powody`, verbatim. `rest` is direct (2.1.102: the
      // record's `restEndpoints` → `patch-api-artifacts-kind-path-frontmatter`,
      // no `restVia`): PATCH /api/artifacts/patch/:path/frontmatter with { applied }.
      cli: na('jedyny realny wołający kończy wdrożenie patcha w wątku, nie w terminalu'),
      mcp: na('deklarację wdrożenia składa wątek, który patch stosuje; kanał `mcp` nie ma wątku zakotwiczonego w patchu'),
      rest: direct(),
    },
    // 2.1.26 — the record's `narzedzia`: `patch-tools-mark-patch-applied` (internal).
    renderings: { internal: ['patch-tools.mark_patch_applied'] },
  });

  /**
   * 2.2.47 (spec-operation `mark-patch-rejected`, M23 `z0xgexf6`) — the patch
   * thread's declaration that its patch contradicts the specification and will
   * not be folded in, with a reason. Frontmatter only: `state: rejected`,
   * `rejected_reason` and the derived `applied: false`; no version-history
   * entry. From the agent channel only `pending → rejected`: a patch already
   * `rejected` is a repeat (no write, no event, the earlier reason kept and
   * returned with `changed: false`), an `applied` one is
   * PATCH_TRANSITION_DENIED, a reason empty after trim INVALID_ARGUMENT. Check
   * and write are one critical section under the shared per-path lock.
   *
   * NOT tagged `decyzja-czlowieka` (see `human-decision.ts`). No `cli` command:
   * the rejection is made by the thread that judges the patch. `rest` is the
   * generic PATCH /api/artifacts/patch/:path/frontmatter.
   */
  registerRow({
    name: 'mark_patch_rejected',
    summary:
      'Declare a patch rejected — it contradicts the specification and will not be folded in — with a reason. Only `pending → rejected` from the agent channel; an applied patch is PATCH_TRANSITION_DENIED, an empty reason INVALID_ARGUMENT. Idempotent: a repeat writes nothing and keeps the earlier reason. Returns `{ path, changed }`, with `rejected_reason` when `changed: false`.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      reason: z
        .string()
        .describe('Why the patch will not be folded into the specification — one or two sentences a human can judge. Must not be empty after trimming.'),
      path: z.string().optional().describe('Patch path relative to the patches root (.claude4spec/patches). Required on every external channel; absent from the internal rendering (isolation).'),
    },
    errorCodes: ['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'PATCH_INVALID_FRONTMATTER', 'PATCH_TRANSITION_DENIED', 'INVALID_FIELD_VALUE'],
    sideEffects: ['file', 'ui-notify'],
    contentInput: 'n/a',
    idempotent: true,
    channels: {
      internal: direct(),
      // The record's `powody`, verbatim. `rest` is direct, rendered by the
      // generic PATCH /api/artifacts/patch/:path/frontmatter (`restEndpoints`:
      // `patch-api-artifacts-kind-path-frontmatter`, no `restVia`).
      cli: na('jedyny realny wołający stwierdza sprzeczność patcha w wątku, nie w terminalu'),
      mcp: na('odrzucenie składa wątek, który patch ocenia; kanał `mcp` nie ma wątku zakotwiczonego w patchu'),
      rest: direct(),
    },
    // The record's `internalTools`: `patch-tools-mark-patch-rejected`.
    renderings: { internal: ['patch-tools.mark_patch_rejected'] },
  });

  /**
   * 2.1.26 (M23 `m23mcp01`) — `list_patches`, the read family's list position:
   * the project's patch set, optionally narrowed to one release (`release`, a
   * release name — 2.1.121, was `brief`) or to one patch state (2.2.47, breaking:
   * `state` — `pending` | `applied` | `rejected` — replaces `applied`). The filter
   * compares the state RESOLVED by the kind contract, and the same value stands
   * in the row; `pending` means only pending, so a rejected patch never returns
   * to a queue. Its one rendering is `transagent-tools · list_patches`
   * (internal), mounted only on a top-level `chat` thread — the orchestrator
   * queues the pending patches of a series from it and re-lists them after
   * every banka. A `patch` thread, closed on one patch, never has it. `rest` is
   * `GET /api/artifacts/patch` (`?release`, `?state`); 2.1.74 — `cli` is
   * `c4s list-patches`, delegating to that route.
   *
   * The order is the domain's (`PatchService.listPatches`: `created_at`
   * ascending, ties by `path`, undated last by `path`); the window is M39's
   * implicit matrix. A release in the filter that does not exist yields an empty
   * list, not a refusal; a `state` outside the domain is VALIDATION in every
   * channel.
   *
   * Class `read`, as `list_briefs` / `list_plans`: `chat` admits it, and the
   * operation never mutates.
   */
  registerRow({
    name: 'list_patches',
    summary:
      "The project's patches — path, title, release, kind, resolved state and creation time, never content — optionally narrowed to one release or to one patch state (`pending`, `applied`, `rejected`); a patch without `state` is read from its older `applied`, else as pending. An invalid state is VALIDATION.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      release: z
        .string()
        .optional()
        .describe('Release name of this specification. Omit for every release; a name with no release returns an empty list.'),
      state: z
        .string()
        .optional()
        .describe('Narrow to one state: `pending`, `applied` or `rejected`. Omit for all.'),
      ...paging,
    },
    errorCodes: ['VALIDATION'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      // 2.1.74 — `cli` is direct, rendered by `c4s list-patches` (the record's
      // `cliCommands`), over the same REST route and so the same
      // `PatchService.listPatches`. The `mcp` reason is the record's, verbatim.
      cli: direct(),
      mcp: na('przegląd zbioru zgłoszeń należy do UI, `c4s list-patches` i REST; klient kanału `mcp` nie ma intencji, której obiektem byłby zbiór patchy'),
      rest: direct(),
    },
    renderings: { internal: ['transagent-tools.list_patches'] },
  });

  // ── M13 entity writes ─────────────────────────────────────────────────────
  //
  // Declared so the profile gate can SEE them. This is what turns the `ask`
  // profile from a posture into a gate: a consulted peer used to be handed these
  // tools and merely discouraged from using them by forced plan mode — but MCP
  // tools are not subject to the built-in read-only filter, so the discouragement
  // was the only thing standing between a peer and a write to the spec it was
  // consulted about. Now they are absent from its `tools/list`.
  //
  // Batch semantics are per-item and NON-TRANSACTIONAL: each element gets its own
  // result envelope, and a refused element (SLUG_CONFLICT, ENTITY_CONFLICT, …)
  // fails alone rather than rolling back its siblings.
  //
  // 2.1.57 — none of the three has a `cli` rendering (the generic `c4s` entity
  // commands only read), and their `rest` cell is the host's GENERIC routes
  // (`POST /api/{pathPrefix}`, `PATCH /api/{pathPrefix}/:slug`,
  // `generated-crud-router.ts`), not a route of their own.

  /**
   * 2.1.26 — the three rows are the M13 records `create-entities`,
   * `update-entities` and `delete-entities`: project scope, direct mediation,
   * direct in all four channels, effects file/db/ui-notify, `errorCodes` exactly
   * the record's `kodyBledow`, and `renderings` the record's `narzedzia` (one
   * `entity-tools` tool per operation, in both agentic channels).
   *
   * ASSUMPTION:dev-2602 — `update_entities` / `delete_entities` declare
   * `ENTITY_NOT_FOUND` as their records do, while their `entity-tools` renderings
   * answer an absent slug with the per-item code `NOT_FOUND`, as the re-rendered
   * `mcp-tool` records state. The row follows the operation record; the tool
   * follows its own.
   */
  const entityWrite = (
    name: string,
    summary: string,
    inputSchema: z.ZodRawShape,
    idempotent: boolean,
    errorCodes: readonly string[],
    contentInput: ContentInputMode,
  ): RowDeclaration => ({
    name,
    summary,
    scope: 'project',
    mediation: 'direct',
    inputSchema,
    errorCodes,
    sideEffects: ['file', 'db', 'ui-notify'],
    /**
     * 0.2.37 — `data` carries the FULL VALUE of every field it changes,
     * `contentBearing` fields with long text payloads included. The partial
     * update an entity mutation offers is partial BY FIELD, never inside a
     * field's content, so there is nothing differential about it (`literal`;
     * the record's `dosłowny`). A delete takes no content at all (`n/a`).
     */
    contentInput,
    idempotent,
    channels: { ...fullParity(), cli: na(CLI_NA_ENTITY) },
    renderings: { internal: [`entity-tools.${name}`], mcp: [`entity-tools.${name}`] },
  });

  registerRow(
    entityWrite(
      'create_entities',
      'Create several entities of one type. Per-item, non-transactional: an explicit slug that already exists fails that item with SLUG_CONFLICT; a collision of the slug derived from the type\'s pattern fails with SLUG_CONFLICT or takes a suffix, per the type\'s `slugCollision` (refusal by default); a refused item leaves the rest applied; an item whose write raised warnings reports them beside its slug.',
      { type: z.string(), items: z.array(z.record(z.string(), z.unknown())).min(1) },
      false,
      ['INVALID_TYPE', 'SLUG_CONFLICT', 'VALIDATION'],
      'literal',
    ),
  );

  /**
   * Addressed by `(type, slug)` per element: `updates[]` carries `slug`, the
   * partial `data` and an optional explicit `newSlug` — the shape the rendering
   * takes. (This row named the list `items`, a second spelling of the input the
   * tool has never accepted.)
   *
   * 2.1.111 — guard `opcjonalny`, per element: an element may carry
   * `expectedHash`, the hash of the entity file the caller based the change on
   * (from `get_entities` or a previous mutation). A different hash on disk fails
   * that element with `ENTITY_CONFLICT` carrying the current hash and writes
   * nothing; the rest of the batch goes on. The check and the write are one
   * critical section (`genericUpdate`). The `entity_version` number serves the
   * history of writes, not the guard.
   */
  registerRow(
    entityWrite(
      'update_entities',
      'Update several entities of one type, partial by field (each changed field gets its full value). Idempotent per element; an absent slug fails that item with ENTITY_NOT_FOUND; an item carrying `expectedHash` other than the hash of the entity file on disk fails with ENTITY_CONFLICT carrying the current hash and writes nothing, the rest still applied; a written item carries the hash of its file after the write; an item whose write raised warnings reports them beside its slug.',
      {
        type: z.string(),
        updates: z
          .array(
            z.object({
              slug: z.string(),
              data: z.record(z.string(), z.unknown()),
              newSlug: z.string().optional(),
              expectedHash: z.string().optional(),
            }),
          )
          .min(1),
      },
      true,
      ['INVALID_TYPE', 'ENTITY_NOT_FOUND', 'VALIDATION', 'ENTITY_CONFLICT'],
      'literal',
    ),
  );

  /**
   * 0.2.86 — two corrections to this row, both from reading the handler.
   *
   * `idempotent: false`: a repeat is NOT a no-op. An absent slug fails that
   * item, deliberately — `entity-tools.ts` states the reason (the generic door
   * answers `{ deleted: false }`, and reporting that as `{ deleted: true }`
   * would tell an agent it removed something that was never there).
   *
   * And the summary names `brokenReferences`, because M43 `echo-free` makes it
   * the substance of the answer rather than a detail: the address of the effect
   * is the slug, and the part the caller could not have predicted is which
   * pages now point at nothing. It is counted BEFORE the delete (afterwards
   * there is nothing left to find), does not block the delete, and rewrites
   * nothing — the soft FK is the author's to repair in prose.
   */
  registerRow(
    entityWrite(
      'delete_entities',
      'Delete several entities of one type. Per-item, non-transactional: an absent slug fails that item with ENTITY_NOT_FOUND and leaves the rest applied, so a repeat is not a no-op. Each deleted item answers with `brokenReferences` — the pages that referenced it, counted before the delete; references neither block the delete nor get rewritten.',
      { type: z.string(), slugs: z.array(z.string()).min(1) },
      false,
      ['INVALID_TYPE', 'ENTITY_NOT_FOUND', 'VALIDATION'],
      'n/a',
    ),
  );

  /**
   * 2.1.26 — M13 record `restore-entity-version`: bring an entity back to an
   * earlier `entity_version` on an explicit decision of the user in the UI.
   *
   * Human-mediated, and rendered in `rest` alone
   * (`POST /api/entities/:type/:slug/versions/:version/restore`, owner
   * `VersionService.restore`). The three other cells are `n/a` with the record's
   * reasons: the act undoes someone else's work, so it is user-initiated, and
   * letting it into the agentic channels first needs a meaning of "restore" for a
   * caller that does not see the history (M13 `m13mcp00`). No `renderings`.
   *
   * Behaviour (the owner's): restoring a version that is a delete tombstone
   * deletes the entity; a deleted entity cannot be restored — no entity or no
   * such version is `NOT_FOUND`; an inactive type is `INVALID_TYPE`; an unknown
   * type, a boot in progress or a missing payload migration is `VALIDATION`.
   * Idempotent: restoring the same version twice leaves the same state. The
   * restored snapshot is written whole (`literal`).
   */
  const RESTORE_NA_REASON = 'akt user-initiated, bo cofa cudzą pracę; przegląd klasyfikacji otwarty';
  registerRow({
    name: 'restore_entity_version',
    summary: 'Restore an entity to an earlier version, on an explicit decision of the user in the UI. Restoring a delete tombstone deletes the entity; a deleted entity cannot be restored.',
    scope: 'project',
    mediation: 'human-mediated',
    inputSchema: { type: z.string(), slug: z.string(), version: z.number().int().positive() },
    errorCodes: ['INVALID_TYPE', 'VALIDATION', 'NOT_FOUND', 'INTERNAL'],
    sideEffects: ['file', 'db', 'ui-notify'],
    contentInput: 'literal',
    idempotent: true,
    channels: {
      internal: na(RESTORE_NA_REASON),
      cli: na(RESTORE_NA_REASON),
      mcp: na(RESTORE_NA_REASON),
      rest: direct(),
    },
  });

  // ── M18 tags ──────────────────────────────────────────────────────────────

  /**
   * 2.1.26 — each row carries its record's `kodyBledow` and its `narzedzia`.
   *
   * The codes are per operation, not one pair for all five: `create_tag` cannot
   * miss a target (it addresses nothing) but can collide (`SLUG_CONFLICT`),
   * `update_tag` can do both, and the three that address an existing tag or
   * entity answer `NOT_FOUND`. A type unknown or inactive is `VALIDATION` — the
   * dedicated `INACTIVE_TYPE` / `ENTITY_NOT_FOUND` of the tag doors are gone.
   * Every row is rendered by its namesake on `reference-tools`, in both agentic
   * channels.
   */
  const tagWrite = (
    name: string,
    summary: string,
    inputSchema: z.ZodRawShape,
    idempotent: boolean,
    errorCodes: string[],
  ) =>
    registerRow({
      name,
      summary,
      scope: 'project',
      mediation: 'direct',
      inputSchema,
      errorCodes,
      sideEffects: ['file', 'db', 'ui-notify'],
      // A tag is a name and a colour; there is no content to describe either way.
      contentInput: 'n/a',
      idempotent,
      channels: { ...fullParity(), cli: na(CLI_NA_TAGS) },
      renderings: { internal: [`reference-tools.${name}`], mcp: [`reference-tools.${name}`] },
    });

  /**
   * 0.2.50 — these five rows are RE-DECLARED to match `reference-tools`, which
   * is what actually runs. They had drifted in a way the catalog's own opening
   * claim ("ONE declaration per operation, RENDERED into four channels") rules
   * out: `create_tag` required `slug` here and `name` there — DISJOINT required
   * fields, so a caller obeying this row failed validation at the MCP boundary
   * and vice versa — and `tag_entity` named its list `tagSlugs` here and `tags`
   * there. Since `inputSchema` is what the REST and CLI channels validate
   * against, the divergence meant one operation with two contracts depending on
   * which door you came through. The MCP shape wins because it is the one in
   * use: a tag is created by NAME (the slug is derived and returned), colour and
   * description are optional, and a tag is not identified by a colour.
   */
  tagWrite('create_tag', 'Create a tag in the registry. The slug is derived from `name` and returned.', { name: z.string(), color: z.string().optional(), description: z.string().optional() }, false, ['VALIDATION', 'SLUG_CONFLICT']);
  // `update_tag` nests its mutable fields under `data` because `reference-tools`
  // does, and for the same reason the four rows around it were corrected: the row
  // is a DECLARATION of the operation that runs, not a second design of it. Left
  // flat, this was the one tag row still carrying the divergence the comment
  // above claims to have closed.
  tagWrite('update_tag', 'Rename or restyle a tag; a slug change propagates through references.', { slug: z.string(), data: z.object({ name: z.string().optional(), color: z.string().nullable().optional(), description: z.string().nullable().optional() }) }, true, ['VALIDATION', 'NOT_FOUND', 'SLUG_CONFLICT']);
  tagWrite('delete_tag', 'Remove a tag from the registry and every entity carrying it.', { slug: z.string() }, true, ['VALIDATION', 'NOT_FOUND']);
  tagWrite('tag_entity', 'Attach tags to an entity. Idempotent — the entity ends up with the UNION of its existing tags and these. Tags that do not exist yet are created.', { type: z.string(), slug: z.string(), tags: z.array(z.string()) }, true, ['VALIDATION', 'NOT_FOUND']);
  tagWrite('untag_entity', 'Detach tags from an entity. Idempotent.', { type: z.string(), slug: z.string(), tags: z.array(z.string()) }, true, ['VALIDATION', 'NOT_FOUND']);

  // ── M02 Pages / M06 Sections — the page WRITE path (item 28) ──────────────
  //
  // The operations the brief names as the sanctioned way to write a page, in
  // place of the agent's built-in `Write`/`Edit`. Declared here for the same
  // reason the entity writes are: a declaration is what the profile gate SEES,
  // and without a row these four would pass through to every profile on the
  // strength of living on a host-owned server.
  //
  // Addressing is `(rootId, relPath)` — a root is part of a page's identity,
  // not a filter over one namespace — except `update_sections`, which addresses
  // by anchor because an anchor is globally unique and already carries its root.
  //
  // The `cli` cells say `direct` with no `c4s` command behind them, and that is
  // the declared contract rather than an oversight: a cell states the mediation
  // class of a channel, not a promise that a command exists. Fifteen other
  // operations are in the same position, and 0.2.13's L14 command surface is
  // read-only by design.
  //
  // 2.1.26 — each row matches its `spec-operation` record (`create-page`,
  // `update-page`, `delete-page`, `move-page`, `update-sections`): `errorCodes`
  // is the record's `kodyBledow`, each code once (no shared base plus extras),
  // `idempotent` its `idempotencja` (`warunkowa` → `'conditional'`), and
  // `renderings` its `narzedzia` — the `page-tools` tool of the same name in
  // both agentic channels.

  const pageWrite = (
    name: string,
    summary: string,
    inputSchema: z.ZodRawShape,
    idempotent: boolean | 'conditional',
    errorCodes: readonly string[],
    contentInput: ContentInputMode,
  ): RowDeclaration => ({
    name,
    summary,
    scope: 'project',
    mediation: 'direct',
    inputSchema,
    errorCodes,
    // `ui-notify` is not decoration: the write is labelled through M40's write
    // token and its reactions are driven to completion before the caller is
    // answered, which is what re-indexes the page and pushes it to open editors.
    sideEffects: ['file', 'db', 'ui-notify'],
    contentInput,
    idempotent,
    channels: { ...fullParity(), cli: na(name === 'update_sections' ? CLI_NA_SECTION : CLI_NA_PAGES) },
    renderings: { internal: [`page-tools.${name}`], mcp: [`page-tools.${name}`] },
  });

  /**
   * `expectedHash` — REQUIRED as of 0.2.15, honoured identically by all four
   * channels.
   *
   * It was optional here, with a note that requiring it would break page saving
   * because the editor did not send one. That was true and is no longer: the
   * editor could not send one because `GET /api/pages/:rootId/*` did not return
   * a hash at all. It does now, so the reason the guard was optional is gone
   * and the guard is mandatory — enforced in `services/page-write.ts` rather
   * than per channel, since a guard only some doors apply is not a guard.
   */
  const expectedHash = {
    expectedHash: z
      .string()
      .describe(
        'REQUIRED. sha256 of the file as last read. Missing → INVALID_ARGUMENT; mismatch → PAGE_CONFLICT carrying the current hash.',
      ),
  };

  /**
   * 0.2.37 — the differential payload, declared ONCE and shared by both
   * operations that take it. The naming is locked at this layer and binds every
   * future differential operation: `replaceWith` (not `replace`, already a
   * section action), `textEdits` (not `edits`, already the section batch), and
   * `expectedMatches` (not `expect`, an echo of `expectedHash`).
   */
  const textEdit = z.object({
    find: z.string().min(1).describe('Matched literally, byte for byte. No regex, no whitespace normalization.'),
    replaceWith: z.string().describe('Inserted in place of every hit; "" deletes the matched text.'),
    expectedMatches: z
      .union([z.number().int().min(1), z.literal('all')])
      .optional()
      .describe('Omitted means EXACTLY ONE. "all" substitutes every hit without declaring a count.'),
  });

  registerRow(
    pageWrite(
      'create_page',
      'Create a page that does not exist yet. Refuses PAGE_EXISTS rather than overwriting — the distinction update_page deliberately does not make.',
      // CreatePageRequest; REST answers CreatePageResponse { rootId, path, hash, version, anchors } (2.1.23),
      // the `create_page` tool the same plus the settled `content` (2.1.26).
      { rootId: z.string(), path: z.string(), content: z.string().optional(), title: z.string().optional() },
      // A second call with the same address is PAGE_EXISTS, not a no-op.
      false,
      // 2.1.27 — a path that leaves the root is INVALID_ARGUMENT, its own code
      // beside the empty path's VALIDATION.
      // 2.1.89 — ROOT_NOT_WRITABLE: a root of a kind with `zapis = nie`.
      ['PAGE_EXISTS', 'ROOT_NOT_FOUND', 'ROOT_NOT_WRITABLE', 'INVALID_ARGUMENT', 'VALIDATION'],
      // There is nothing on the page yet to substitute fragments of.
      'literal',
    ),
  );

  /**
   * 0.2.37 — TWO modes, and the row has to carry both.
   *
   * 2.1.26 — `idempotent: 'conditional'`, the record's `warunkowa`: the literal
   * branch is idempotent by content, the differential branch is not (replaying
   * it answers `FIND_NOT_FOUND`, the `delete` class of behaviour). Until the
   * field had a third value this row said `true` and left the summary to repair
   * the half-truth.
   *
   * This is also the first row whose `rest` cell renders onto TWO routes —
   * `PUT` for the literal mode, `PATCH` for the differential one. See the
   * `ChannelCell` doc in `catalog.ts` for the conditions that permits.
   */
  registerRow(
    pageWrite(
      'update_page',
      'Write a page — create or replace: EITHER in full (`body` plus optional `frontmatter`, which replaces the page\'s frontmatter wholesale) OR differentially (`textEdits` — literal find/replaceWith substitutions over the whole file, frontmatter included). Exactly one of the two per call; both or neither is INVALID_ARGUMENT. The literal mode creates a page missing from a known root rather than answering NOT_FOUND (the `update-page` record) — which is how the editor saves a new page. The differential mode is NOT idempotent — replaying it answers FIND_NOT_FOUND. Both modes carry M06\'s ANCHOR_LOSS guard, overridable with `dropAnchors`; the returned `hash` is taken after the in-band anchor injection.',
      {
        rootId: z.string(),
        path: z.string(),
        body: z.string().optional(),
        frontmatter: z.record(z.string(), z.unknown()).optional(),
        textEdits: textEdit.array().min(1).optional(),
        dropAnchors: z.array(z.string()).optional(),
        ...expectedHash,
      },
      'conditional',
      // ASSUMPTION:dev-0101 — an unknown root is ROOT_NOT_FOUND (the row: NOT_FOUND).
      // 2.1.89 — ROOT_NOT_WRITABLE has its producer: a root of a kind with `zapis = nie`.
      // No NOT_FOUND for a missing page: the literal mode creates it (2.1.14; the record's `zachowanie` since 2.1.27).
      ['PAGE_CONFLICT', 'ROOT_NOT_FOUND', 'ROOT_NOT_WRITABLE', 'INVALID_ARGUMENT', 'FIND_NOT_FOUND', 'MATCH_COUNT_MISMATCH', 'ANCHOR_LOSS', 'VALIDATION'],
      'literal+diff',
    ),
  );

  /**
   * 2.1.26 — the record's guard is `opcjonalny`, and the row carries it as an
   * optional `expectedHash`: the REST rendering takes it (query or body) and a
   * mismatch is `PAGE_CONFLICT`. The `delete_page` tool withdrew the parameter
   * this window, so in the agentic channels the guard does not run — a property
   * of the rendering, not of the operation. A page that is not there is a
   * success with `deleted: false`, never a refusal, hence `idempotent: true`.
   */
  registerRow(
    pageWrite(
      'delete_page',
      'Delete a page. The content stays recoverable through file_version — the delete authors a tombstone rather than dropping the history.',
      {
        rootId: z.string(),
        path: z.string(),
        expectedHash: z
          .string()
          .optional()
          .describe('Optional. sha256 of the file as last read; a mismatch → PAGE_CONFLICT carrying the current hash.'),
      },
      true,
      ['ROOT_NOT_FOUND', 'ROOT_NOT_WRITABLE', 'PAGE_CONFLICT', 'VALIDATION'],
      // A delete names a page and carries no content at all.
      'n/a',
    ),
  );

  /**
   * 0.2.78 — a move is its own operation, not a create plus a delete.
   *
   * `contentInput: 'n/a'` because it never sees the content: the bytes are
   * relocated by an atomic rename and the format adapter is not invoked at all.
   * `idempotent: false` for the reason `create_page` is — a replay names a
   * source that no longer exists and answers `NOT_FOUND`, which puts it in the
   * `delete` class rather than the `replace` class.
   *
   * `rest` renders it as `POST /api/pages/:rootId/move`, with both paths in the
   * body; the route's own comment carries why the URL cannot hold them.
   */
  registerRow(
    pageWrite(
      'move_page',
      'Move a page to another path within the SAME root — one call covers both renaming a file and moving it to a different directory. The content is never read or re-serialized, so the hash is unchanged; citations of the old path are rewritten afterwards, each as its own write. NOT idempotent: a replay answers NOT_FOUND.',
      { rootId: z.string(), from: z.string(), to: z.string(), ...expectedHash },
      false,
      // 2.1.27 — the record declares NOT_IMPLEMENTED (a root without a record
      // store) and no longer VALIDATION: an empty `from`/`to` is INVALID_ARGUMENT.
      ['PAGE_CONFLICT', 'PAGE_EXISTS', 'NOT_FOUND', 'ROOT_NOT_FOUND', 'ROOT_NOT_WRITABLE', 'INVALID_ARGUMENT', 'NOT_IMPLEMENTED'],
      'n/a',
    ),
  );

  registerRow(
    pageWrite(
      'update_sections',
      'Edit one or more sections of ONE page, addressed by anchor. A convenience over update_page — read-modify-write of the whole page with the same primitive — not a separate store, and not a structural gap in the model. Six actions: `replace`/`append`/`insert_after` take `content` (2.1.7: `replace` and `append` act on the section\'s OWN body — below the heading, before its first subsection — and refuse a heading at or above the section\'s level), `delete` takes neither, `edit` (0.2.37) takes `textEdits` — literal substitutions inside the addressed subtree — and `rename` (0.2.100) takes `heading`, rewriting the heading line alone with its level and its anchor kept. TRANSACTIONAL: the single exception to the partial-success rule, because every edit rewrites the same file. One anchor may carry several actions; elements whose claims on the page (as it was before the write) collide refuse the batch, and `results[]` has one row per element.',
      {
        ...expectedHash,
        edits: z.array(
          z.object({
            anchor: z.string(),
            action: z.enum(['replace', 'append', 'insert_after', 'delete', 'edit', 'rename']),
            content: z.string().optional(),
            textEdits: textEdit.array().min(1).optional(),
            heading: z.string().optional(),
          }),
        ).min(1),
        dropAnchors: z.array(z.string()).optional(),
      },
      // 2.1.26 — `'conditional'` (the record's `warunkowa`): `replace` is
      // idempotent by content, `rename` by heading text, `delete` with
      // SECTION_NOT_FOUND on a repeat; `append`, `insert_after` and `edit` are
      // not, and a batch is as idempotent as the product of its edits.
      //
      // `dropAnchors` does not change that: a superset of what a repeat call
      // actually drops is legal precisely so the idempotent actions stay
      // idempotent when the declaration is replayed verbatim.
      'conditional',
      [
        'SECTION_NOT_FOUND',
        'INVALID_ARGUMENT',
        'FIND_NOT_FOUND',
        'MATCH_COUNT_MISMATCH',
        'ANCHOR_LOSS',
        'ANCHOR_DUPLICATE',
        // 0.2.77 — the whole batch is refused before any edit reaches the file
        // when the addressed page's section projection is marked stale. A write
        // that takes its coordinates from a projection that did not recompute
        // lands in the wrong place, which is the one outcome worth refusing for.
        'INDEX_STALE',
        'PAGE_CONFLICT',
        'ROOT_NOT_FOUND',
        'VALIDATION',
      ],
      'literal+diff',
    ),
  );

  // ── M08 TODOs / M14 Page Links / M30 Static HTML — the UI's read routes ────
  //
  // 2.1.26 — five operations whose only rendering is a REST route the UI calls
  // (`GET /api/todos`, `/api/todos/counts`, `/api/page-links`,
  // `/api/page-links/counts`, `GET /api/static/:rootId/*`), plus the `@`
  // autocomplete, which the agentic channels and the CLI reach through
  // `search_pages`. Each row is its `spec-operation` record: project, direct,
  // no side effects, idempotent, `rest: direct`, the other three cells `n/a` or
  // `via` with the record's `powody` verbatim, `errorCodes` its `kodyBledow`
  // (`n/d` → none), no `renderings` (`narzedzia: []`). Declared as `read`, so no
  // profile is admitted anything new: no MCP tool carries any of these names.

  /** A read rendered by the UI's REST route alone, with the record's three reasons. */
  const restOnlyRead = (
    name: string,
    summary: string,
    inputSchema: z.ZodRawShape,
    errorCodes: readonly string[],
    reasons: { internal: string; cli: string; mcp: string },
  ): RowDeclaration => ({
    ...coreRead(name, summary, inputSchema, errorCodes),
    channels: { internal: na(reasons.internal), cli: na(reasons.cli), mcp: na(reasons.mcp), rest: direct() },
  });

  /**
   * The reasons M08 and M14 give for the three cells a UI route leaves empty —
   * verbatim, although "the code's operation catalogue does not declare it"
   * stops being true with these very rows. ASSUMPTION:dev-2606
   */
  const uiRouteOnly = {
    internal: 'kod renderuje operację wyłącznie trasą REST interfejsu, a katalog operacji kodu jej nie deklaruje',
    cli: 'brak komendy `c4s`; kod renderuje operację wyłącznie trasą REST interfejsu',
    mcp: 'kod renderuje operację wyłącznie trasą REST interfejsu, a katalog operacji kodu jej nie deklaruje',
  };

  // M08 — `GET /api/todos/counts`: `{ byPath, total }`, keyed `${rootId}:${relPath}`.
  registerRow(
    restOnlyRead(
      'get_todo_counts',
      'Count the TODO markers per root and per page, for the page-tree badges.',
      {},
      [],
      uiRouteOnly,
    ),
  );

  // M08 — `GET /api/todos`: every marker of the project at once, each with the
  // anchor of the section it stands in — a write address for M06's operations.
  registerRow(
    restOnlyRead(
      'list_todos',
      'List every TODO marker of the specification pages, each with the address of the section it stands in — all at once, no window, no response budget.',
      {},
      [],
      uiRouteOnly,
    ),
  );

  // M14 — `GET /api/page-links/counts`: the counters alone, cheap on purpose
  // (badge, invalidation on `pageLinks:changed`); the list is `list_page_links`.
  registerRow(
    restOnlyRead(
      'get_page_link_counts',
      'Counts of broken links, unresolved mentions and all links between pages — the counters alone, never the list.',
      {},
      [],
      uiRouteOnly,
    ),
  );

  // M14 — `GET /api/page-links`: the whole project's link maps at once, keys
  // composite `${rootId}:${relPath}`; never page content.
  registerRow(
    restOnlyRead(
      'list_page_links',
      'The link map between pages with reverse links and unresolved mentions, for the whole project at once — no window, no response budget, never page content.',
      {},
      [],
      uiRouteOnly,
    ),
  );

  /**
   * M14 — `GET /api/page-links/autocomplete`: top-N candidates for an `@` prefix,
   * 10 by default and 50 at most, over self ∪ the source root's `linkTargets`;
   * an unknown source root is skipped, not refused. The agentic channels and the
   * CLI reach the same need through `search_pages` with `pathInclude`.
   */
  registerRow({
    ...coreRead(
      'search_link_targets',
      'Suggest link targets for the path prefix typed after `@` in the editor — the top N candidates (10 by default, at most 50), never the whole map.',
      {
        q: z.string().optional().describe('The path prefix typed after `@`.'),
        limit: z.number().int().positive().max(50).optional().describe('How many candidates — 10 when omitted, at most 50.'),
        root: z.string().optional().describe('The source page\'s root, searched first; an unknown one is skipped, not refused.'),
      },
      [],
    ),
    channels: {
      internal: via('search_pages', 'podpowiadanie pod kursor jest potrzebą edytora, a agent adresuje strony pełną ścieżką i sięga po `pathInclude`'),
      cli: via('search_pages', 'podpowiadanie pod kursor jest potrzebą edytora; w terminalu stronę znajduje się wyszukiwaniem stron zawężonym po ścieżce (`pathInclude`)'),
      mcp: via('search_pages', 'podpowiadanie pod kursor jest potrzebą edytora, a agent adresuje strony pełną ścieżką i sięga po `pathInclude`'),
      rest: direct(),
    },
  });

  /**
   * M30 — `GET /api/static/:rootId/*`: the raw bytes of a file inside a root with
   * a facade, for an iframe. A root outside that set (unknown, or `sidebar:
   * hidden`) is ROOT_NOT_FOUND with no fallback to `pages`; an empty path, one
   * that leaves the root's `dir`, and a missing file are refused without a code.
   * 2.2.8 (record `get-static-file`): the row's subject is `pages`; on a root of
   * kind `skills` the operation reads the subject `skills`. No agent channel, so
   * only the Capability Model applies, with no access evaluation.
   */
  registerRow(
    restOnlyRead(
      'get_static_file',
      'The raw bytes of a file inside a root with a facade, so the UI can render it in an iframe.',
      { rootId: z.string(), path: z.string() },
      ['ROOT_NOT_FOUND'],
      {
        internal: 'wynikiem są bajty pod render w iframe; treść spec agent czyta operacjami rdzenia M39',
        cli: 'plik jest adresowalny wprost URL-em, więc komenda nie dodaje nic ponad pobranie bajtów',
        mcp: 'wynikiem są bajty pod render w iframe; treść spec agent czyta operacjami rdzenia M39',
      },
    ),
  );

  // ── M10 Plans / M21 Briefs / M11 peer consult ─────────────────────────────
  //
  // Registered for the gate's sake; the classes match what the coarse server
  // dimensions already mount, so no profile's reach changes here.

  /**
   * 0.2.98 — `create_plan` moved from `agent-mediated` (via `update_plan` / via
   * `run_turn`) to `direct` in every channel: one call founds the plan file,
   * its first version and a top-level carrier thread, and starts no turn.
   * Same deliberate exception to "from outside you pass intent, not shape" as
   * `create_brief`. A taken slug is a refusal, not a suffixed variant.
   *
   * 2.1.110 — the `create-plan` record lists its channels explicitly, with no
   * change of behaviour: `internal` → `plan-tools-create-plan` (thread mount),
   * `cli` → the `create-plan` command, `mcp` → `plan-tools-create-plan-explicit`
   * (threadless mount), `rest` → `post-api-plans` (`POST /api/plans`). The
   * catalog's `renderings` keep carrying only the two tool renderings; the cli
   * command and the REST route name this operation themselves. The one plan
   * that reaches master WITHOUT a carrier thread is not founded here: a plan
   * brought by a Run's shadow acceptance, whose provenance is the Run's commit
   * and record (M10 `353mb55m`).
   */
  registerRow({
    name: 'create_plan',
    summary:
      'Create a plan file together with its carrier thread (top-level, `context_type = chat`, `plan_path` set) from a `title` and the full `content`. Never runs a turn. A slug that is taken is PLAN_ALREADY_EXISTS; empty content is INVALID_ARGUMENT. Answers `{ planPath, hash, threads }`.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      title: z
        .string()
        .describe('Derives the plan slug once (slugify(title)); immutable afterwards. A taken slug is refused, not suffixed.'),
      content: z
        .string()
        .optional()
        .describe('The full plan markdown, verbatim — the first version. Empty after trim is INVALID_ARGUMENT, and nothing is created.'),
    },
    errorCodes: ['PLAN_ALREADY_EXISTS', 'INVALID_ARGUMENT'],
    sideEffects: ['file', 'db'],
    contentInput: 'literal',
    // A second identical call hits the slug the first one took.
    idempotent: false,
    channels: fullParity(),
    // 2.1.26 — the `create-plan` record's `narzedzia`: one `create_plan` per mount.
    renderings: { internal: ['plan-tools.create_plan'], mcp: ['plan-tools.create_plan'] },
  });

  /**
   * 2.1.13 — M10 thread isolation (`m10mcp00`): the plan operations' `path` is
   * REQUIRED externally and ABSENT in `internal` (M43 `explicit-addressing`,
   * isolation exception — `OWNER_THREAD_ISOLATION.plan`). The raw shape below is
   * the superset; each rendering shapes it through `addressing.ts`. No thread
   * default for an optional `path` exists any more. A thread with nothing pinned
   * reads `plan: null`; PLAN_NOT_FOUND is the code of an unknown `path` only.
   * Read, edit and the version axis have no `cli` command.
   */
  const PLAN_PATH_DESC = 'Plan path relative to the plans root (.claude4spec/plans). Required on every external channel; ABSENT in `internal`, where M10 declares thread isolation and the plan is the one pinned to the thread (`chat_thread.plan_path`).';
  /**
   * 2.1.26 — the records' `powody.cli`, verbatim (Polish, as the other rows'
   * `n/a` reasons taken from records): `get_plan`, `update_plan`,
   * `list_plan_versions`, `get_plan_version`.
   */
  const PLAN_NO_CLI = 'jedynym realnym wołającym jest agent w wątku albo użytkownik w UI, nie człowiek w terminalu';
  /** 2.1.48 — the `get-plan` record's own `powody.cli` (the UI reads the detail route's editor projection, not this operation). */
  const GET_PLAN_NO_CLI = 'jedynym realnym wołającym jest agent w wątku, nie człowiek w terminalu';
  /** Both mounts of `plan-tools` render the operation under its own name. */
  const planRenderings = (tool: string) => ({ internal: [`plan-tools.${tool}`], mcp: [`plan-tools.${tool}`] });

  registerRow({
    name: 'get_plan',
    summary:
      'Returns the caller the header of one plan and, per the artifact read contract, its content, outline or hits.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().optional().describe(PLAN_PATH_DESC),
      ...artifactReadContractInput,
    },
    /**
     * 2.1.26 — the `get-plan` record's codes: PLAN_NOT_FOUND for an unknown
     * explicit `path`, NOT_FOUND for a pinned plan whose file is gone,
     * PLAN_INVALID_FRONTMATTER for a file that is not a plan, INVALID_ARGUMENT for
     * a malformed scope, an empty `path` or a refused view.
     *
     * 2.2.10 (spec-operation `get-plan`, M36 `0htz88vj`) — the row applies the
     * artifact read contract: the seven contract parameters next to `path`, and
     * `CONTENT_CHANGED` for a `hash` that no longer matches the whole file. The
     * payload is the header (with the plan's `title`, `applied`,
     * `currentVersion`, `createdAt`, `updatedAt`), one view and `truncated` —
     * never `content` or `body`.
     */
    errorCodes: ['PLAN_NOT_FOUND', 'INVALID_ARGUMENT', 'CONTENT_CHANGED', 'NOT_FOUND', 'PLAN_INVALID_FRONTMATTER'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na(GET_PLAN_NO_CLI),
      mcp: direct(),
      rest: direct(),
    },
    renderings: planRenderings('get_plan'),
  });

  /**
   * 2.1.26 (M10 `m10mcp00`) — `list_plans`, the eighth plan operation: the
   * project's plan set, from which a caller picks a plan to read, change or hand
   * to a child thread. Rendered internally by `transagent-tools · list_plans`
   * (top-level `chat` thread only — `created_at` ascending, `applied` filter,
   * M39 window) and externally by `plan-tools · list_plans` on the threadless
   * mount, where the caller names the plan by `path` anyway. The thread mount of
   * `plan-tools` carries no list (M10 thread isolation). `rest` is
   * `GET /api/artifacts/plan` (the `/plans` page's list, M10 `m10api00`). The
   * record declares no codes (`n/d`).
   *
   * 2.1.27 — the record's `zachowanie` states the behaviour of the core
   * (`PlanService.listPlans({ order: 'created' })`): the `applied` filter (a
   * plan with no key counts as `false`), `created_at` ascending — immutable in
   * the plan's frontmatter (`q1txzrf0`) — ties by `path`, and the M39
   * implicit-matrix window (`8suur17i`). The rest rendering answers in that
   * order; the `/plans` page arranges the rows for display itself.
   *
   * Class `read`, as `list_briefs`: the gate matches by name and `chat` admits
   * no `brief`-like class for a read, and the operation never mutates. The input
   * is the operation's — the `applied` filter and the window; the external
   * rendering's `search` is a shape of that channel.
   */
  registerRow({
    name: 'list_plans',
    summary:
      "The project's plans — path, title and dates, never content (`get_plan` reads that) — to pick one to read, change or hand to a child thread. Filter with `applied`.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      applied: z
        .boolean()
        .optional()
        .describe('Narrow to applied (true) or not yet applied (false). Omit for all.'),
      ...paging,
    },
    errorCodes: [],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na('brak komendy `c4s`: jedynym realnym wołającym jest agent w wątku albo użytkownik w UI, nie człowiek w terminalu'),
      mcp: direct(),
      rest: direct(),
    },
    renderings: { internal: ['transagent-tools.list_plans'], mcp: ['plan-tools.list_plans'] },
  });

  registerRow({
    name: 'update_plan',
    summary:
      "Edit a plan through EXACTLY ONE of three input variants: `content` (the whole plan, literally), `textEdits` (literal substitutions counted over the whole plan), or `edits` (a transactional section batch addressed by anchor, with the same six actions and the same collision rules as update_sections). More than one variant, or none, is INVALID_ARGUMENT. The first update in a thread with no plan requires `title` and creates the file; the slug is slugify(title) and immutable thereafter.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().optional().describe(PLAN_PATH_DESC),
      title: z.string().optional().describe('Required when the thread has no plan yet — this call creates it.'),
      /**
       * 0.2.43 — the top-level `action` is GONE, and so are `anchor` and
       * `heading`. A call names a VARIANT instead, and the action dictionary
       * moved inside `edits[]` where it grew from three values to five.
       *
       * All three are `.optional()` here for the reason `expectedHash` is: "one
       * of three, and exactly one" is not a zod shape. The enforcement is
       * `selectPlanVariant`, run before any I/O, so no channel can be laxer.
       */
      content: z.string().optional(),
      textEdits: textEdit.array().min(1).optional(),
      edits: z
        .array(
          z.object({
            anchor: z.string(),
            action: z.enum(['replace', 'append', 'insert_after', 'delete', 'edit', 'rename']),
            content: z.string().optional(),
            textEdits: textEdit.array().min(1).optional(),
            heading: z.string().optional(),
          }),
        )
        .min(1)
        .optional(),
      /**
       * 0.2.15 — required by the operation on every call EXCEPT the first one in
       * a thread, which creates the plan and has nothing to be stale against.
       * A zod shape cannot say "required unless", so the enforcement lives in
       * `PlanService.update`; `.optional()` here would otherwise read as the
       * guard being optional, which it is not.
       *
       * 0.2.43 — computed over the WHOLE plan in every variant, a batch touching
       * a single section included. The hash is never narrowed to a subtree.
       */
      expectedHash: z.string().optional().describe('REQUIRED except on the call that creates the plan.'),
      changeSummary: z.string(),
    },
    /**
     * 2.1.13 — the row's nine codes (`katalog-operacji-m10`). `IMMUTABLE_FIELD`
     * is the `rest` rendering's (the editor save, `PUT /api/artifacts/plan/<path>/content`
     * → `updateContent`); `VALIDATION` / `NOT_FOUND` left: the internal mount has
     * no `path` to validate and always runs in an existing thread, and a missing
     * external `path` is INVALID_ARGUMENT.
     */
    /*
     * 2.1.26 — the `update-plan` record's thirteen codes. Beyond the nine above:
     * `NOT_FOUND` (a pinned plan whose file is gone) and `PLAN_INVALID_FRONTMATTER`
     * (a file that is not a plan) from the shared loader; `VALIDATION` and
     * `UNKNOWN_ARTIFACT_KIND` from the `rest` rendering (the M36 artifact route's
     * body validation and its kind lookup).
     */
    errorCodes: [
      'PLAN_CONFLICT',
      'PLAN_NOT_FOUND',
      'SECTION_NOT_FOUND',
      'AMBIGUOUS_ANCHOR',
      'FIND_NOT_FOUND',
      'MATCH_COUNT_MISMATCH',
      'MISSING_TITLE',
      'IMMUTABLE_FIELD',
      'INVALID_ARGUMENT',
      'VALIDATION',
      'PLAN_INVALID_FRONTMATTER',
      'NOT_FOUND',
      'UNKNOWN_ARTIFACT_KIND',
    ],
    sideEffects: ['file', 'db', 'ui-notify'],
    /**
     * 0.2.43 — the differential mode the 0.2.37 row said was "a separate change
     * with its own owner". This is that change: `textEdits` at the top level and
     * inside an `edits[]` entry, with the same engine and the same naming as the
     * page tools.
     */
    contentInput: 'literal+diff',
    /**
     * 2.1.26 — `idempotencja: warunkowa` (the record's `powody.idempotencja`):
     * `content`, `replace` and `rename` are idempotent by content; `delete`
     * answers SECTION_NOT_FOUND on a repeat, `edit` / `textEdits` FIND_NOT_FOUND,
     * and `append` / `insert_after` duplicate.
     */
    idempotent: 'conditional',
    channels: {
      internal: direct(),
      cli: na(PLAN_NO_CLI),
      mcp: direct(),
      rest: direct(),
    },
    renderings: planRenderings('update_plan'),
  });

  /** 2.1.13 — the plan's version axis (`file_version`, rootId `plans`): metadata only, oldest first. */
  registerRow({
    name: 'list_plan_versions',
    summary:
      "A plan's version history from `file_version` — metadata without content, oldest first (offset 0 is version 1), windowed by `limit` / `offset`. A thread with no plan pinned lists nothing; an unknown `path` is PLAN_NOT_FOUND.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().optional().describe(PLAN_PATH_DESC),
      ...paging,
    },
    // 2.1.26 — the `list-plan-versions` record's four codes (as `get_plan`'s).
    errorCodes: ['PLAN_NOT_FOUND', 'INVALID_ARGUMENT', 'NOT_FOUND', 'PLAN_INVALID_FRONTMATTER'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na(PLAN_NO_CLI),
      mcp: direct(),
      // GET /api/artifacts/plan/<path>/versions — the plan adapter's `listVersions`
      // (routes/artifacts.ts): PLAN_NOT_FOUND for an unknown path.
      rest: direct(),
    },
    renderings: planRenderings('list_plan_versions'),
  });

  registerRow({
    name: 'get_plan_version',
    summary:
      'One version snapshot of a plan, with its content, addressed by `(path, version)`. An unknown `path` is PLAN_NOT_FOUND; a version off the plan\'s axis is INVALID_ARGUMENT.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().optional().describe(PLAN_PATH_DESC),
      version: z.number().int(),
    },
    errorCodes: ['PLAN_NOT_FOUND', 'INVALID_ARGUMENT'],
    sideEffects: ['none'],
    // A version snapshot is immutable.
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na(PLAN_NO_CLI),
      mcp: direct(),
      // GET /api/artifacts/plan/<path>/versions/:version — the plan adapter's
      // `getVersion`: PLAN_NOT_FOUND / INVALID_ARGUMENT, as on mcp.
      rest: direct(),
    },
    renderings: planRenderings('get_plan_version'),
  });

  /**
   * 0.2.14 — the plan's execution flag, declared because it is an operation the
   * catalog would otherwise not classify (`toolAdmittedByProfile` takes the
   * permissive branch for anything unknown on the host's own surface, which
   * makes an omission indistinguishable from a decision).
   *
   * The cell `plans:write` (class `plan`) matches `get_plan`/`update_plan`, so no profile's reach
   * changes: every profile that already mounts `plan-tools` gets this tool too.
   * That is the intent — the posture gate deliberately does not cover it.
   *
   * 2.1.101 (M10 `m10opappl`, M43 `rp99fpc1`) — not a human decision: the flag
   * declares the plan executor's own work, so the row carries no
   * `decyzja-czlowieka` tag (it is absent from `HUMAN_DECISION_OPERATIONS`) and
   * no channel of it is gated. The executor may be the c4s turn of a remote
   * Run (`c4s agent --plan` opens a thread pinned to the plan, whose
   * `plan-tools` mount carries this tool); the flag then reaches the master
   * with the Run's shadow, and the user unsets it in the UI as always.
   * 2.1.113 (M10 `m10opappl`, M63 `hx4nlv5i`) — the third actor: the loop of
   * the workflow `plan-execution` sets the flag, on its input plan only — since
   * 2.1.129 through its `finalize` node calling `mark_plan_applied`, and since
   * 2.1.145 through its `close` node, which replaces `finalize`, settles the
   * out-of-scope reports and marks the input plan even when some remain
   * (`plan-execution/plan-execution.json`), locally and in a Run (where it
   * travels with the shadow).
   * The record's channels are structured (`internalTools`, `mcpTools`,
   * `cliCommands`, `restEndpoints`, no `*Via`): `renderings` below is its
   * `internalTools` / `mcpTools`, `cli` is `n/a` because `cliCommands` is
   * empty, and `rest` is `direct` on its one `restEndpoints` entry,
   * `patch-api-artifacts-kind-path-frontmatter`.
   */
  registerRow({
    name: 'mark_plan_applied',
    summary:
      "Declare a plan applied to the specification. One-way from the agent channel — `applied: false` is INVALID_ARGUMENT; only the user unsets it. Idempotent: a repeat at the same value writes nothing.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().optional().describe(PLAN_PATH_DESC),
      applied: z.boolean().describe('Must be true from a non-user channel.'),
    },
    /**
     * 0.2.15 — `IMMUTABLE_FIELD` is GONE from this row: it was unreachable.
     * The shape accepts only `path` and `applied`, and `updateFrontmatter`
     * copies only `title`/`applied` forward, so no argument to this operation
     * can reach the immutability guard. A code no parameter can provoke is a
     * code to delete or a missing parameter to add — here it is the former; the
     * guard stays reachable through the generic REST frontmatter route, which
     * has its own row.
     */
    // 2.1.13 — PLAN_NOT_FOUND for an unknown external `path`; INVALID_ARGUMENT
    // for `applied: false` and for a thread with no plan pinned
    // (ASSUMPTION:dev-0002). 2.1.26 — the `mark-plan-applied` record adds the
    // loader's two: NOT_FOUND (a pinned plan whose file is gone) and
    // PLAN_INVALID_FRONTMATTER (a file that is not a plan).
    errorCodes: ['PLAN_NOT_FOUND', 'INVALID_ARGUMENT', 'NOT_FOUND', 'PLAN_INVALID_FRONTMATTER'],
    // No `db`: a frontmatter-only plan write deliberately records no
    // `file_version` row, so the plan's version history is untouched.
    sideEffects: ['file', 'ui-notify'],
    // A boolean flag in frontmatter — the caller supplies no content at all.
    contentInput: 'n/a',
    idempotent: true,
    channels: {
      internal: direct(),
      // Deliberately no `c4s` command — the flag is declared by the thread that
      // executed the plan or by the `plan-execution` loop, never the terminal.
      // 2.1.26 — the record's `powody.cli`, verbatim (2.1.113: the loop joins).
      cli: na('wołającymi są wątek wykonujący plan i pętla workflow wykonania planu, a nie człowiek w terminalu'),
      mcp: direct(),
      // 2.1.13 — the row says `direct`: the rendering (2.1.101: the record's
      // `restEndpoints` → `patch-api-artifacts-kind-path-frontmatter`) is
      // PATCH /api/artifacts/plan/<path>/frontmatter with { applied }, which calls
      // PlanService.updateFrontmatter — the same core function, not a proxy
      // operation (`update_artifact_frontmatter` is not a catalog row).
      rest: direct(),
    },
    renderings: planRenderings('mark_plan_applied'),
  });

  /**
   * 2.1.13 — `execute_plan`, sheet `katalog-operacji-m10` row 8: handing control
   * back to the user is a decision, not the execution of someone else's, so the
   * row is `human-mediated` and renders on `rest` only —
   * `POST /api/plans/:planId/create-thread` (`attachThreadToPlan`): a new thread
   * with the plan pinned, the execution prompt landing in the composer as an
   * editable draft. No tool renders it, so no profile's reach changes.
   */
  const EXECUTE_PLAN_NA = 'akt user-initiated; przegląd tej klasyfikacji jest otwarty';
  registerRow({
    name: 'execute_plan',
    summary:
      'Open a new thread over a plan, with the plan pinned to it; the execution prompt lands in the composer as an editable draft. User-initiated. An unknown plan is PLAN_NOT_FOUND.',
    scope: 'project',
    mediation: 'human-mediated',
    inputSchema: {
      planId: z.string().describe('The plan the thread opens over (its path relative to the plans root).'),
    },
    errorCodes: ['PLAN_NOT_FOUND', 'INVALID_ARGUMENT'],
    sideEffects: ['db', 'ui-notify'],
    // Every trigger opens a new thread.
    idempotent: false,
    channels: {
      // 2.1.26 — the `execute-plan` record's `powody`, verbatim; `narzedzia` is empty.
      internal: na(EXECUTE_PLAN_NA),
      cli: na(EXECUTE_PLAN_NA),
      mcp: na(EXECUTE_PLAN_NA),
      rest: direct(),
    },
  });

  /**
   * 0.2.94 — brief creation, and the release that stops mediating it.
   *
   * Until 0.2.93 the row read `agent-mediated`: every channel but `rest` went
   * `via run_turn` with a `brief` context, because the BODY was the turn's
   * output. That is the right shape for a caller who has a release window and
   * no text. It is exactly wrong for the opposite caller — an external coding
   * agent that has read the repository and the specification, knows the drift,
   * and needs only a durable artifact. `content` makes the body an INPUT, so
   * the mediation has nothing left to do and the row becomes `direct`.
   *
   * `internal` is `na`, and not for want of a rendering: a turn in a `brief`
   * thread is anchored in ONE artifact and writes that artifact's text. Minting
   * a second brief is not an act of the brief's author.
   *
   * `mcp` is `direct` with no tool behind it yet — a declaration ahead of its
   * rendering, deliberately. The M39 parity assertion covers the external
   * reader's rows; this one sits with `create_patch`, outside that set.
   *
   * 2.1.26 — the `create-brief` record: `narzedzia` is empty, so no rendering
   * is named; the `mcp` cell stays `direct` as the record declares it (M21
   * `01ytpznn` records the missing external tool as an open item). The
   * `internal` reason is the record's `powody.internal`, verbatim. The service
   * answers the path, the hash and both ends of the window as resolved.
   *
   * 2.1.27 — the record's `zachowanie` drops the initial thread and the thread
   * list from the operation: `create_brief` writes the brief file only, and
   * answers no thread list. The top-level initial thread is opened by the
   * REST route that composes this write with `pinArtifactThread`, the M36 pin
   * (2.2.8 `m36bind01`).
   */
  registerRow({
    name: 'create_brief',
    summary:
      'Mint a brief file — with a ready-made body (`content`, stored verbatim), or empty for a release window. Writes the file only: never runs an agent turn, opens no thread. Answers `{ briefPath, hash, origin }`. The window-and-terminal route: an agent founds a brief through its first brief write (`update_brief` with `title` in a thread with no brief), with or without an origin, with the same window validation.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      // 2.1.121 (M21 `evyvs198`): the optional origin — a window of RELEASED
      // releases of an attached specification. Omitted = a brief from a conversation.
      origin: z
        .object({
          specProjectId: z.string().describe('The declared specification project, from the workspace registry.'),
          fromReleaseName: z
            .string()
            .nullable()
            .describe('A released release, or `null` = from the beginning of the specification.'),
          toReleaseName: z.string().describe('A released release — the end of the window; required.'),
          roots: z
            .string()
            .array()
            .optional()
            .describe('Page roots of that specification; omitted or `[]` = all of them.'),
        })
        .optional()
        .describe('The origin of the brief. Omitted = a brief from a conversation, with no window to validate.'),
      content: z
        .string()
        .optional()
        .describe(
          'The full brief body, stored verbatim under the generated frontmatter. Omitted leaves a heading-only file. Empty after trim is VALIDATION, and no file is written.',
        ),
      suffix: z.string().optional().describe('Appended to the generated file slug; settles a collision.'),
    },
    /**
     * 2.1.13 — the row's two codes. An end of the window naming no release is
     * `VALIDATION` (`BriefService.requireWindowRelease`): the window is an input,
     * not a resource the operation reads — it used to leak the release store's
     * own code, undeclared here.
     */
    // 2.1.121 (spec-operation `create-brief`): with an origin the operation reads
    // the attached specification before the file is allocated (M64) — its
    // readiness codes, `RELEASE_NOT_FOUND` for an end outside the released
    // releases, `BRIEF_WINDOW_REVERSED` for `from` later than `to`.
    errorCodes: [
      'VALIDATION',
      'BRIEF_SAME_RELEASE',
      'BRIEF_WINDOW_REVERSED',
      // 2.2.8 (brief §4.4): `SPEC_PROJECT_NOT_DECLARED` is gone from the record —
      // an origin the relation does not enable is `ACCESS_DENIED` (M77 `3wkpfj2n`).
      'SPEC_PROJECT_UNAVAILABLE',
      'RELEASE_NOT_FOUND',
      ACCESS_DENIED,
    ],
    sideEffects: ['file', 'db', 'ui-notify'],
    /**
     * `literal`: the caller hands over finished text, exactly as `create_patch`
     * does. There is no prior body for a differential mode to match against —
     * the operation is what brings the artifact into being.
     */
    contentInput: 'literal',
    // Every call mints a NEW brief file; `suffix` is how a caller settles the
    // slug collision that follows. 2.1.27 — the operation opens no thread: the
    // initial thread is the REST route's composition (`POST /api/briefs`,
    // M21 `47opytlw`), not part of `create_brief`.
    idempotent: false,
    channels: {
      // 2.1.151 — the `create-brief` record's `powody.internal`, verbatim.
      internal: na(
        'agent zakłada brief pierwszym zapisem briefu z tytułem w swoim wątku, który przypina brief do tego wątku; osobna operacja zakładania dałaby brief bez wątku albo z cudzym. Brak kanału nie odbiera agentowi okna, bo okno niesie wariant zakładania zapisu briefu',
      ),
      cli: direct(),
      mcp: na(MCP_NA_BRIEF),
      rest: direct(),
    },
  });

  /**
   * 0.2.13 (tier C) — `list_briefs` was missing from the catalog.
   *
   * It is reachable in three channels and has been for releases: `c4s
   * list-briefs`, `GET /api/artifacts/brief`, and the briefs list in the UI. It
   * was simply never declared, so nothing gated it and nothing checked its
   * parity — the exact gap the catalog exists to make visible. It surfaced when
   * item 23 moved `c4s list-briefs` onto its server route and the command had no
   * operation to name.
   *
   * 2.1.13 — `internal` is `direct`, as the M21 row declares it, and it is a
   * declaration WITHOUT a rendering: `brief-tools` does not render it, and M21
   * says so in writing ("jej komórka `internal` jest dziś deklaracją bez
   * pokrycia", `01ytpznn`) — it waits for the routing rule, like `create_brief`'s
   * `mcp`. (Until 2.1.12 the code wrote `na` here, a value the row never had.)
   *
   * Paging is the row's: `limit` / `offset`, with `total` counted AFTER the
   * `implemented` filter and before the window (`c4s list-briefs`; REST pages on
   * `?limit` / `?offset` the same way).
   *
   * 2.1.18 (M21 `01ytpznn`, M44 `3f5ej79s`) — the `internal` cell stays `direct`
   * and now HAS a rendering: `list_briefs` on `transagent-tools`, mounted only on
   * a top-level `chat` thread, never in a `brief` thread (`brief-tools` keeps its
   * four tools). The class moves `brief` → `read` for that reason: the gate
   * matches by name and `chat` admits no `brief` class, so a `brief`-class row
   * would withhold the rendering from the only thread it exists for (and plan
   * mode would list a read as mutating). The operation reads and never mutates
   * — `sideEffects: ['none']` — which is what `read` means.
   *
   * 2.1.26 — the `list-briefs` record names its one rendering
   * (`transagent-tools-list-briefs`, internal).
   *
   * 2.1.88 — the record drops its own `mcp` channel: `mcp` is `n/a` with the
   * record's reason (the external server carries no tool; the list is a user
   * surface — UI, `c4s list-briefs`, `GET /api/artifacts/brief` — and agentically
   * only `transagent-tools` renders it, in a thread of a value whose row names
   * the orchestration server). The row has no `mcp` rendering, and the external
   * profile gate therefore never exposes it.
   *
   * 2.1.151 (M21 `01ytpznn`) — the `internal` rendering moves to `brief-tools`
   * (`brief-tools-list-briefs`), mounted on every `codebase_chat` thread; it is
   * no longer a position of `transagent-tools`. The class stays `read`.
   */
  registerRow({
    name: 'list_briefs',
    summary: 'Briefs of the project, newest `generated_at` first (a tie by `path`), each with its origin when it has one; optionally narrowed to implemented or pending.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      implemented: z
        .boolean()
        .optional()
        .describe('Narrow to implemented (true) or pending (false). Omit for all.'),
      ...paging,
    },
    errorCodes: ['VALIDATION'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: direct(),
      mcp: na(MCP_NA_BRIEF),
      rest: direct(),
    },
    renderings: { internal: ['brief-tools.list_briefs'] },
  });

  registerRow({
    name: 'get_brief',
    summary:
      'Returns the caller the header of one brief and, per the artifact read contract, its content, outline or hits.',
    scope: 'project',
    mediation: 'direct',
    /**
     * 2.1.13 — addressing is `path` (+ the read window `range?`), under the
     * `explicit-addressing` rule (M43, `addressing.ts`): the row no longer
     * declares an `internal` default from `chat_thread.brief_path` — binding the
     * brief through the thread is a rendering of the `internal` channel
     * (`brief-tools`' thread mount), not a contract of the operation. Every
     * external rendering requires `path` (the `brief` profile, `profiles.ts`).
     *
     * 2.1.14 — M21 declares thread isolation (`01ytpznn`,
     * `OWNER_THREAD_ISOLATION.brief`): the `internal` rendering of every
     * addressed brief operation carries NO `path` — absent, not optional.
     *
     * Codes: `BRIEF_NOT_FOUND` for an unknown path, `INVALID_ARGUMENT` for a
     * window starting past the end of the file (stating its size) or malformed,
     * and (2.1.26, the `get-brief` record) `BRIEF_INVALID_FRONTMATTER` for a file
     * of the briefs root whose frontmatter is not a brief's. Renderings: the
     * thread mount (`brief-tools-get-brief`, internal). 2.1.121 (M12
     * `ecawzsbr`): the threadless `brief-tools-get-brief-explicit` (mcp) is gone —
     * `mcp` is `n/a` with the record's reason.
     *
     * 2.2.10 (spec-operation `get-brief`, M36 `0htz88vj`) — the row applies the
     * artifact read contract: the seven contract parameters next to `path`, and
     * `CONTENT_CHANGED` for a `hash` that no longer matches the whole file. The
     * payload is the header, one view and `truncated` — never `body`.
     */
    inputSchema: {
      path: z.string().optional().describe('Brief path relative to the briefs root (.claude4spec/briefs). Required on every external channel; absent from the internal rendering (isolation).'),
      ...artifactReadContractInput,
    },
    errorCodes: ['BRIEF_NOT_FOUND', 'INVALID_ARGUMENT', 'CONTENT_CHANGED', 'BRIEF_INVALID_FRONTMATTER'],
    sideEffects: ['none'],
    idempotent: true,
    channels: { ...fullParity(), mcp: na(MCP_NA_BRIEF) },
    renderings: { internal: ['brief-tools.get_brief'] },
  });

  registerRow({
    name: 'update_brief',
    summary:
      'Write a brief body through EXACTLY ONE of two input shapes — `action` + `content` (replace / append / insert_after_section) or `textEdits` (literal substitutions counted over the whole body) — guarded by a REQUIRED `expectedHash`. Answers `{ newHash, replacements?, warning?, briefPath? }` — `warning` when an `insert_after_section` target is missing (appended at the end) or ambiguous (after the first match). In a `codebase_chat` thread with no brief, the first call founds one: `title` + `action` + `content`, an optional origin `{ spec, from, to, roots? }` validated like `create_brief` before any file or pin, no `expectedHash`; the answer carries `briefPath`.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().optional().describe('Brief path relative to the briefs root (.claude4spec/briefs). Required on every external channel; absent from the internal rendering (isolation).'),
      // 2.1.151 (M21 `01ytpznn`) — internal only: the heading of the brief the
      // first call founds in a `codebase_chat` thread without one.
      title: z
        .string()
        .optional()
        .describe('Founding only: required on the first call in a thread with no brief; refused once the thread has one.'),
      // 2.2.36 (M21 `01ytpznn`, spec-operation `update-brief`) — internal only:
      // the release window of the brief the first call founds. Validated like
      // `create_brief`'s origin before the file is written and the thread pinned.
      origin: z
        .object({
          spec: z.string().describe('The declared specification project.'),
          from: z.string().nullable().describe('A released release, or `null` = from the beginning.'),
          to: z.string().describe('A released release — the end of the window; required.'),
          roots: z.string().array().optional().describe('Page roots of that specification; omitted or `[]` = all of them.'),
        })
        .optional()
        .describe('Founding only: the release window of the founded brief; omitted = a brief without one. Refused once the thread has a brief.'),
      action: z.enum(['replace', 'append', 'insert_after_section']).optional(),
      content: z.string().optional(),
      anchor: z.string().optional(),
      heading: z.string().optional(),
      textEdits: textEdit.array().min(1).optional(),
      // 2.1.151 — required on every edit of an existing brief, not on the
      // founding call (which has nothing to be stale against). A zod shape cannot
      // say "required unless": the renderings enforce it before any write.
      expectedHash: z.string().optional().describe('REQUIRED on every edit of an existing brief; not needed for the founding call.'),
      changeSummary: z.string().optional(),
    },
    /**
     * 0.2.86 — the codes the renderings actually raise. 2.1.13 — the row's four
     * (`BRIEF_NOT_FOUND`, `BRIEF_CONFLICT`, `IMMUTABLE_FIELD`, `VALIDATION`):
     * the service now answers an unknown path with `BRIEF_NOT_FOUND` itself
     * instead of the generic `NOT_FOUND` the CLI used to rename. 2.1.14 — a
     * malformed input shape (both `action`/`content` and `textEdits`, neither,
     * or half of the action shape) is the row's `VALIDATION`.
     *
     * ASSUMPTION:m21-dev-0001 — plus the codes the M43 differential engine and
     * `insert_after_section` raise, which the row's code cell does not list
     * (`INVALID_ARGUMENT` for overlapping matches, `FIND_NOT_FOUND`,
     * `MATCH_COUNT_MISMATCH`, `MISSING_TARGET`).
     *
     * 2.1.26 — the `update-brief` record lists exactly these, plus
     * `BRIEF_INVALID_FRONTMATTER` (the write reads the brief first).
     */
    errorCodes: [
      'BRIEF_NOT_FOUND',
      'BRIEF_CONFLICT',
      'VALIDATION',
      'INVALID_ARGUMENT',
      'IMMUTABLE_FIELD',
      'MISSING_TARGET',
      // 2.1.151 — the founding call without `title`.
      'MISSING_TITLE',
      'FIND_NOT_FOUND',
      'MATCH_COUNT_MISMATCH',
      'BRIEF_INVALID_FRONTMATTER',
      // 2.2.36 — the founding call's origin, validated like `create_brief`'s.
      'BRIEF_SAME_RELEASE',
      'BRIEF_WINDOW_REVERSED',
      'SPEC_PROJECT_UNAVAILABLE',
      'RELEASE_NOT_FOUND',
    ],
    sideEffects: ['file', 'db', 'ui-notify'],
    /**
     * 0.2.86 — the differential mode the 0.2.37 row deferred: `textEdits`, same
     * engine and field names as `update_page` / `update_sections` / `update_plan`.
     * 2.1.14 — the row's `opis treści` is `obydwa`: exactly one shape per call.
     */
    contentInput: 'literal+diff',
    /**
     * 2.1.26 — the record's `idempotencja: warunkowa`: `replace` is idempotent
     * by content; `append`, `insert_after_section` and `textEdits` are not.
     */
    idempotent: 'conditional',
    channels: { ...fullParity(), cli: na(CLI_NA_BRIEF), mcp: na(MCP_NA_BRIEF) },
    renderings: { internal: ['brief-tools.update_brief'] },
  });

  /**
   * 2.1.13 — `mark_brief_implemented`, the M21 row that had no catalog entry.
   *
   * Sets the one mutable frontmatter field, `implemented`. Addressing is `path`
   * (`explicit-addressing`; the row no longer declares an `internal` default
   * from the thread). Renderings: `c4s mark-brief-implemented` (cli, true only)
   * and `PATCH /api/artifacts/brief/<path>/frontmatter { implemented }` (rest,
   * the UI's two-way toggle). `internal` is `direct` with NO `brief-tools` tool:
   * the cells of the `brief` value row do not expose it (M21 `01ytpznn` — "zawężenie
   * na poziomie profilu, a nie wartość komórki"; `implemented` is the
   * implementer's or the human's fact, not the brief author's).
   *
   * Idempotent: a repeat at the value the file already holds writes nothing
   * (`BriefService.updateFrontmatter`). Codes: `BRIEF_NOT_FOUND` for an unknown path,
   * `IMMUTABLE_FIELD` for any other frontmatter key (the M36 family guard).
   *
   * 2.1.26 — the `mark-brief-implemented` record: `internal` is `n/a` with the
   * record's reason (the operation states a fact about code the thread does not
   * see), no rendering is named, and `BRIEF_INVALID_FRONTMATTER` joins the codes
   * (the flag write reads the brief first).
   *
   * 2.1.101 (M21 `mb8v7ra9`, `01ytpznn`) — the MCP channel does not carry the
   * flag: `mcp` is `n/a` with the record's `powody.mcp`, so the external server
   * exposes no `mark_brief_implemented` tool (the external `brief` profile sees
   * only reading, editing and versions of a brief). The flag is set by the
   * implementer in the terminal or by the user in the UI. 2.1.103 (M21
   * `mb8v7ra9`, M65 `q1eqh2kp`): after the last unit the brief implementation
   * loop of a Codebase project calls this operation in the brief's project (the
   * spec project's own `BriefService.updateFrontmatter`, `specProjectWrite`);
   * an external harness still may, through `c4s mark-brief-implemented`.
   * 2.1.122 (M21 `mb8v7ra9`, `47opytlw`): in a `brief-implementation` run the
   * flag is set by the context agent of the `finalize` node after the auditor's
   * verdict `complete`, and the brief file enters the run commit behind that
   * node; a brief left empty by an interrupted generation is an ordinary brief,
   * and `Implement` on it ends in a question of the run's planner, not in a
   * refusal of M21. The record's channels
   * are structured: `internalTools` and `mcpTools` are empty (no `renderings`
   * here), `cliCommands` is `mark-brief-implemented` (`cli: direct`, the
   * `c4s mark-brief-implemented` contribution) and `restEndpoints` is
   * `patch-api-artifacts-kind-path-frontmatter` (`rest: direct`), no `*Via`.
   * Not a human decision (M43 `rp99fpc1`): no `decyzja-czlowieka` tag.
   *
   * 2.1.102 — effects `file` + `ui-notify` (no `db`): the flip adds no version.
   */
  registerRow({
    name: 'mark_brief_implemented',
    summary: "Set a brief's `implemented` frontmatter flag — the only mutable field of a brief. Answers the brief's path, frontmatter and hash.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().describe('Brief path relative to the briefs root (.claude4spec/briefs).'),
      implemented: z
        .boolean()
        .optional()
        .describe('The value to set. Omitted = true (the terminal implementer\'s "done"); the UI may set false.'),
    },
    errorCodes: ['BRIEF_NOT_FOUND', 'IMMUTABLE_FIELD', 'BRIEF_INVALID_FRONTMATTER'],
    // 2.1.102 (M36 `m10appl1`) — the record's `efekty` lose `db`: the flag flip
    // adds no row to the brief's version history (the `briefs` axis is content-only).
    sideEffects: ['file', 'ui-notify'],
    contentInput: 'n/a',
    idempotent: true,
    // 2.1.121 (spec-operation `mark-brief-implemented`): `internal` is `direct`,
    // rendered by `implementation-tools-mark-brief-implemented`. 2.1.122 (M21
    // `mb8v7ra9`, M65 `g6kq8zug`): the caller in a run is the context agent of the
    // node `finalize`, after the auditor's verdict `complete` (no longer the
    // auditor); outside a run, a human (Settings popover / any editor) or
    // `c4s mark-brief-implemented`. The codes stay as they were.
    channels: {
      internal: direct(),
      cli: direct(),
      mcp: na(
        'projekt z briefami nie ma powierzchni zewnętrznej MCP: ta wymaga stron, których projekt codebase nie ma; znacznik ustawia węzeł przebiegu, implementer przez `c4s mark-brief-implemented` albo użytkownik w UI',
      ),
      rest: direct(),
    },
    renderings: { internal: ['implementation-tools.mark_brief_implemented'] },
  });

  registerRow({
    name: 'list_brief_versions',
    summary: "A brief's version history (metadata only), oldest first.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().optional().describe('Brief path relative to the briefs root (.claude4spec/briefs). Required on an external connection; absent from the internal rendering (isolation).'),
      ...paging,
    },
    // 2.1.13 — the row's one code: an unknown path is BRIEF_NOT_FOUND, never an
    // empty list (`BriefService.listVersionsAddressed`, behind every rendering).
    errorCodes: ['BRIEF_NOT_FOUND'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      // 2.1.26 — the `list-brief-versions` record's `cli: n/a`, its reason
      // verbatim (M21 L14 `xqksf67f` names no brief-history command).
      cli: na('brak komendy `c4s` historii briefu: implementer w terminalu czyta bieżący brief, nie jego historię'),
      mcp: na(MCP_NA_BRIEF),
      rest: direct(),
    },
    renderings: { internal: ['brief-tools.list_brief_versions'] },
  });

  registerRow({
    name: 'get_brief_version',
    summary: 'One version snapshot of a brief, with its content.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      path: z.string().optional().describe('Brief path relative to the briefs root (.claude4spec/briefs). Required on an external connection; absent from the internal rendering (isolation).'),
      version: z.number().int().positive(),
    },
    // 2.1.13 — BRIEF_NOT_FOUND for an unknown path (the row's code).
    // ASSUMPTION:dev-0003 — plus INVALID_ARGUMENT for a version off the history
    // (stating 1..N), the "validation error" the mcp-tool entity names; it
    // replaces the undeclared VERSION_NOT_FOUND / VALIDATION.
    errorCodes: ['BRIEF_NOT_FOUND', 'INVALID_ARGUMENT'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      // 2.1.26 — the `get-brief-version` record's `cli: n/a`, its reason verbatim.
      cli: na('brak komendy `c4s` historii briefu: implementer w terminalu czyta bieżący brief, nie jego historię'),
      mcp: na(MCP_NA_BRIEF),
      rest: direct(),
    },
    renderings: { internal: ['brief-tools.get_brief_version'] },
  });

  registerRow({
    name: 'ask',
    summary: 'Consult another claude4spec specification synchronously. The peer runs read-only and returns { threadId, answer }.',
    scope: 'workspace',
    // 2.1.26 — the `ask` record: `agent-mediated`, because the call costs a
    // turn of the PEER's agent.
    mediation: 'agent-mediated',
    inputSchema: {
      message: z.string(),
      project: z.string().describe('Registry `id` of the peer project (required in the mcp channel; the CLI falls back to cwd walk-up).'),
      workspace: z.string().optional().describe('Workspace selector; needed only when the id exists in N>1 workspaces.'),
      server: z.string().optional().describe('Address override; valid only together with `project`.'),
      threadId: z.string().optional(),
      model: z.string().optional(),
      // 2.1.108 — the full set of reasoning levels; absent = the peer decides.
      effort: z.enum(REASONING_LEVELS).optional(),
    },
    // The record's nineteen codes (M11 `m11dcore`; 2.1.88 adds PROJECT_WITHOUT_CONSULTATION,
    // M05 WORKFLOW_THREAD_NO_TURN), in three groups by the
    // moment the error arises: local validation, the peer endpoint's HTTP status
    // (2.1.26 adds RESUME_CONFIG_LOCKED, its 409), and the turn body. 2.1.58
    // adds the two `cli`-only resolver codes of a workspace with a home:
    // WORKSPACE_NOT_REGISTERED and WORKSPACE_FILE_INVALID.
    errorCodes: [
      'PROJECT_NOT_FOUND',
      'PROJECT_ID_NOT_FOUND',
      'AMBIGUOUS_WORKSPACE',
      'AMBIGUOUS_PROJECT',
      'WORKSPACE_NOT_REGISTERED',
      'WORKSPACE_FILE_INVALID',
      'SERVER_NOT_RUNNING',
      'SERVER_NOT_RECOGNIZED',
      'INVALID_ARGS',
      'PROJECT_NOT_IN_WORKSPACE',
      // 2.1.88 (M11 `m11dcore`) — 422 of the peer's create-thread route: its
      // registry has no value with `Wejście: konsultacja`.
      'PROJECT_WITHOUT_CONSULTATION',
      'NOT_FOUND',
      'STREAM_IN_PROGRESS',
      // M05 (`hnlgssmw`) — 409 of the peer's ask route: the named peer thread is
      // a workflow thread, which has no turns.
      'WORKFLOW_THREAD_NO_TURN',
      'AGENT_UNAVAILABLE',
      'AGENT_ERROR',
      'TIMEOUT',
      'ABORTED',
      'RESUME_CONFIG_LOCKED',
      // 2.2.8 (M77 `3wkpfj2n`, brief §2.5): the access evaluation's refusal
      // toward the peer project.
      ACCESS_DENIED,
    ],
    /**
     * 2.2.18 (record `ask`, M11 `o4g1r0g0`) — `db` only: the peer writes just a
     * `chat_thread` + `chat_message`; its pages, entities, plans, briefs and
     * code stay untouched, and the answer names no artifact. The question is
     * not content, so `contentInput` is `n/a`.
     */
    sideEffects: ['db'],
    contentInput: 'n/a',
    idempotent: false,
    channels: fullParity(),
    // The record's `narzedzia`: `c4s-tools-ask` in both agentic channels.
    renderings: { internal: ['c4s-tools.ask'], mcp: ['c4s-tools.ask'] },
  });

  // ── M13 type-specific operations (per §7 of the release) ──────────────────
  //
  // The operations entity plugins declare in their `backend.mcpServer` slot
  // that the window carries a `spec-operation` record for (`link_dto`,
  // `unlink_dto`): the row answers for the record's channels and renderings.
  //
  // 2.1.78 (M44) — a row here is NOT what classifies a plugin tool for the
  // profile gate any more. A plugin server's tool takes its class from the
  // plugin's own `mcpTool(..., operationClass)` declaration (base layer only;
  // `write` when undeclared or project-local), so plugin operations with no
  // record have no row at all.

  const typeOp = (
    name: string,
    summary: string,
    dzialanie: 'read' | 'write',
    idempotent: boolean,
    inputSchema: z.ZodRawShape = {},
    overrides: Partial<Pick<OperationDeclaration, 'contentInput' | 'channels' | 'renderings'>> = {},
  ) =>
    registerRow({
      name,
      summary,
      scope: 'project',
      mediation: 'direct',
      // 2.2.8 (M43 `l3route0`) — a plugin operation declares its action; its subject is the entities.
      przedmiot: 'entities',
      dzialanie,
      cele: [],
      towarzyszy: null,
      // These names belong to plugin `${type}-tools` servers: the marker keeps
      // the row from classifying a HOST tool that shares the name — see
      // `contributedBy` in `catalog.ts`. (The gate classifies the plugin's own
      // tool by its declaration, not by this row.)
      contributedBy: 'plugin',
      inputSchema,
      errorCodes: dzialanie === 'write' ? ['NOT_FOUND', 'VALIDATION'] : ['NOT_FOUND'],
      sideEffects: dzialanie === 'write' ? ['file', 'db', 'ui-notify'] : ['none'],
      /**
       * 0.2.37 — `literal`, declared on the host's behalf for the rows a plugin
       * contributes. A plugin's write takes the full value of what it sets (a
       * cell, a column, a row); the differential vocabulary is M02/M06's and is
       * not offered here. A plugin that wanted to offer one would need a row of
       * its own saying so, which is exactly what this field is for.
       */
      contentInput: 'literal',
      idempotent,
      channels: {
        internal: direct(),
        cli: direct(),
        mcp: direct(),
        // Reachable over REST through the generic host proxy
        // (`POST /api/entities/:type/tools/:tool`) rather than a route of its own.
        rest: via('call_type_tool', 'generic host proxy — the plugin contributes no router'),
      },
      ...overrides,
    });

  /**
   * 2.1.26 — a plugin row the window carries no `spec-operation` record for
   * names no `renderings`: its agentic `direct` cells are rendered by the
   * `${type}-tools` server of the plugin that contributes it, which the plugin
   * host mounts at runtime. The host core does not know plugin servers by name
   * (plugin ↔ core boundary), so the row stays silent about which one.
   */

  /**
   * 2.1.78 (M44, M13 `sxzegart`) — no rows for `spreadsheet`'s eight operations
   * or `ui-kit-component`'s `audit_ui_kit_components` (2.1.119: `ac` has no
   * type-specific operation left at all). Their class comes from the plugin's own
   * declaration (`mcpTool(..., operationClass)`), which the profile gate reads
   * off the mounted server — not from this catalog. The rows existed only to
   * classify those tools for the gate; the window carries no `spec-operation`
   * record for any of them.
   */

  /**
   * endpoint — 2.1.26, the M13 records `link-dto` / `unlink-dto`. Both idempotent
   * (a repeated link or unlink is a no-op, not a refusal); unlink without a
   * statusCode removes every binding of the pair in that relation. Addressed by
   * `(endpoint, dto)` with the relation; no content input (`n/a`) — the binding
   * is fully determined by the identifiers. 2.1.27 — `rest` is `direct`: the
   * endpoint plugin's own resource routes `POST|DELETE /api/endpoints/:slug/dtos`
   * reach the same functions, so the generic proxy is not their only road;
   * `internal` and `mcp` render through the plugin's `endpoint-tools` server
   * (`narzedzia`).
   */
  const DTO_LINK_SHAPE = {
    endpointSlug: z.string(),
    dtoSlug: z.string(),
    relation: z.enum(['request', 'response', 'error']),
    statusCode: z.number().optional(),
  };
  const dtoLinkOverrides = (tool: string) => ({
    contentInput: 'n/a' as const,
    channels: {
      internal: direct(),
      cli: na(CLI_NA_ENTITY),
      mcp: direct(),
      rest: direct(),
    },
    renderings: { internal: [`endpoint-tools.${tool}`], mcp: [`endpoint-tools.${tool}`] },
  });
  typeOp('link_dto', 'Bind a DTO to an endpoint in one relation role. Idempotent — an identical binding already present is a no-op.', 'write', true, DTO_LINK_SHAPE, dtoLinkOverrides('link_dto'));
  typeOp('unlink_dto', 'Remove a DTO binding from an endpoint; without statusCode every binding of the pair in that relation. Idempotent — nothing to remove is a no-op.', 'write', true, DTO_LINK_SHAPE, dtoLinkOverrides('unlink_dto'));

  // ── M05 Agent turn ────────────────────────────────────────────────────────

  /**
   * 0.2.15 — `run_turn` is declared, and its MCP rendering is `runTransagent`.
   *
   * The spec has always named this operation `run_turn`; the code has always
   * called its one rendering `runTransagent`, and the catalog knew neither — so
   * `toolAdmittedByProfile` took the permissive branch for it, which makes an
   * omission indistinguishable from a decision. The row closes that, and the
   * `via` cell records the naming gap explicitly instead of leaving two names
   * for one thing scattered across two repositories.
   *
   * `{ threadId, summary }` is the whole answer, on purpose: the child turn's
   * full transcript stays in the child's own context. Echoing it upward would
   * spend the parent's context on text the parent never asked to read, which is
   * the entire reason the child is a separate turn.
   *
   * The concurrency guard is STATEFUL, not hash-based: at most ONE child in
   * flight at a time, because the tool call blocks until the child finishes
   * (2.1.18: further calls in the same turn go through once the previous one has
   * returned — a series is the caller's loop, not an operation), and a second
   * turn on a live session is refused with `STREAM_IN_PROGRESS` rather than
   * queued. Batch spawn is unsupported.
   */
  registerRow({
    name: 'run_turn',
    summary:
      'Delegate a unit of work to a turn in a DELEGATED thread of this specification, in a chosen contextType: the first call founds a top-level thread whose delegation marker points at the calling thread (visible on the lists); a continuation (threadId) runs the next turn in that same delegated thread and returns its id — binding, plan mode, config and session stay the same. Returns { threadId, summary } — a concise summary, never the transcript; a failure after the thread was founded carries its id. At most one delegation in flight at a time; the call blocks until the delegated turn finishes, and further calls in the same turn are allowed once the previous one has returned.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      contextType: z
        .string()
        .optional()
        .describe(
          "A dispatch value of the project's context type registry; omitted means the default row. For a continuation it must equal the delegated thread's context type.",
        ),
      message: z.string(),
      payload: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Keys of the value's Thread column. Ignored on continuation, where the binding is the delegated thread's own."),
      planMode: z
        .boolean()
        .optional()
        .describe(
          'Open the delegated thread in plan mode (read-only builtins). Top-level, not a payload key — payload is per-contextType, plan_mode is a generic chat_thread column. Ignored on continuation, where the thread keeps its own plan mode, and never inherited from the calling thread.',
        ),
      threadId: z
        .string()
        .optional()
        .describe(
          'Id of a delegated thread of the calling project to continue: the next turn runs in that same thread, with its binding, plan mode, locked session config and session, and the same id is returned. Omit to found a new delegated thread.',
        ),
    },
    // 2.1.26 — the `run-turn` record adds NOT_FOUND: a continuation thread
    // that does not exist.
    errorCodes: ['AGENT_ERROR', 'STREAM_IN_PROGRESS', 'RESUME_CONFIG_LOCKED', 'NOT_FOUND'],
    sideEffects: ['file', 'db', 'ui-notify'],
    /**
     * A turn writes files, but its caller hands over an instruction, not
     * content — whatever lands on disk is the child's doing, through the write
     * operations' own rows. There is nothing here for a `find` to address.
     */
    contentInput: 'n/a',
    idempotent: false,
    /**
     * 2.1.26 — the four cells and their reasons are the `run-turn` record's
     * `powody`, verbatim. `mcp` is `n/a`, no longer `via runTransagent`: an
     * external connection is not a turn, and `runTransagent` renders
     * `spawn_child_turn` (its `narzedzia`), which `internal` reaches `via`.
     * The record names no tool of its own, so the row carries no `renderings`.
     */
    channels: {
      // 2.1.193 (M46 `4sbakmtp`) — the record's `powody`, verbatim.
      internal: via(
        'spawn_child_turn',
        'agent wbudowany osiąga bieg tury zleconej wyłącznie przez zlecenie tury; turę, którą prowadzi we własnym wątku, prowadzi bez tej operacji',
      ),
      cli: na('brak powierzchni CLI — turę zleconą zakłada się wyłącznie z wnętrza tury'),
      mcp: na(
        'połączenie zewnętrzne nie jest turą: serwer zlecający turę montuje się tylko w wątku czatu najwyższego poziomu, który nie jest wątkiem zleconym, nigdy na zewnątrz',
      ),
      rest: na('brak powierzchni REST — jedynym wołającym jest tura zleceniodawcy'),
    },
  });

  /**
   * 0.2.87 (M46) — the child-thread spawn behind `run_turn`'s internal channel.
   *
   * Agent-mediated: it costs a turn of the built-in agent (the child's). Internal only —
   * the dispatcher (`TransagentDispatcher`) is the one caller; no CLI, MCP or REST door.
   *
   * 0.2.111: NOT idempotent — every call founds a new child thread of the caller and
   * runs a turn in it, a continuation included. A call with `threadId` addresses the
   * banka whose session and binding the new row takes over (the referenced row is not
   * modified); without it the binding comes from `contextType` and the artifact address
   * from `payload` (2.1.18): `patch` requires `patchPath`, `chat` takes an optional
   * `planPath` (without it the banka founds a new plan); 2.1.151 (M46 `exchr4q9`): there
   * is no `brief` branch any more. No guard token: session exclusivity is enforced by the dispatcher's refusals
   * (`STREAM_IN_PROGRESS`, `RESUME_CONFIG_LOCKED`). Single-target: one child per call and
   * at most one child in flight at a time; further calls in the same parent turn are
   * allowed once the previous one has returned (2.1.18 — the dispatcher serializes
   * them; a batch spawn would be a promise the depth guard cannot keep). The rules the spec lists for this row — echo-free (only
   * `summary` returns), error-code-once (a child failure surfaces once, as the parent's
   * `tool_result.isError`), explicit-addressing (a continuation names its `threadId`,
   * never "the last child") — have no catalog field; they are upheld by the dispatcher.
   *
   * 2.1.88 (M46 `exchr4q9`) — the record's `zachowanie` adds the value-set rule: a
   * `contextType` outside the closed branch set, or of the set but absent from the
   * PROJECT's context type registry, is `INVALID_ARGS` before anything is founded
   * (`admittedTransagentContextTypes`, one validation step in the dispatcher). The
   * project's capability is not read for it: the registry already reflects it.
   */
  registerRow({
    name: 'spawn_child_turn',
    // 2.1.193 (M46 `4sbakmtp`, `tr4ndisp`): one path for every `project` value — a
    // delegated top-level thread with `delegated_by`, continued in the same row.
    summary:
      'Delegate a turn to a delegated thread, in the current project or — with cross-project-transagent — in another project of the workspace: a new call founds a top-level thread with delegated_by = the caller\'s <workspace>/<project>/<threadId>, binding the artifact addressed by payload (keys of the value\'s Thread column) and plan_mode; a continuation (threadId) runs the next turn in that same thread. Refusals (the access evaluation of `threads:dispatch` toward another project, the target\'s context release, INVALID_ARGS for a value or payload key outside the rule, NOT_FOUND, STREAM_IN_PROGRESS, RESUME_CONFIG_LOCKED, PLAN_MODE_UNAVAILABLE) land before anything is founded. Background tasks are off. At most one delegation in flight at a time; sequential calls in one turn are allowed. Returns { project, threadId, turnMessageId, summary, artifact }.',
    scope: 'project',
    mediation: 'agent-mediated',
    inputSchema: {
      contextType: z.string().optional(),
      message: z.string(),
      project: z.string().optional(),
      payload: z.record(z.string(), z.unknown()).optional(),
      planMode: z.boolean().optional(),
      model: z.string().optional(),
      effort: z.string().optional(),
      threadId: z.string().optional(),
    },
    errorCodes: [
      'AGENT_ERROR',
      'TIMEOUT',
      'IDLE_TIMEOUT',
      'ABORTED',
      'INVALID_ARGS',
      'NOT_FOUND',
      'STREAM_IN_PROGRESS',
      'RESUME_CONFIG_LOCKED',
      // 2.2.8 (brief §4.4): `PROJECT_DELEGATION_DENIED` is gone from the record —
      // another project is refused by the access evaluation of `threads:dispatch`,
      // with `ACCESS_DENIED` (M77 `3wkpfj2n`, brief §2.5).
      ACCESS_DENIED,
      'PLAN_MODE_UNAVAILABLE',
      // 2.1.199 (M43 `j9aeyfam`): rule `plan-mode-delegation`.
      PLAN_MODE_DELEGATION_DENIED,
    ],
    sideEffects: ['file', 'db', 'ui-notify'],
    contentInput: 'n/a',
    idempotent: false,
    // 2.1.26 — the `spawn-child-turn` record's `powody`, verbatim, and its one
    // rendering (`narzedzia`: `transagent-tools-runtransagent`, internal).
    channels: {
      internal: direct(),
      cli: na('operacja wewnętrzna — osiągalna wyłącznie przez `run_turn` z wnętrza tury'),
      mcp: na('operacja wewnętrzna; połączenie zewnętrzne nie jest turą, więc nie ma tury, z której wątek byłby zlecony'),
      rest: na(
        'operacja wewnętrzna: zleca ją agent w biegu własnej tury, więc żądanie z zewnątrz nie ma tury, z której by ją wykonać',
      ),
    },
    renderings: { internal: ['transagent-tools.runTransagent'] },
  });

  /**
   * 2.1.26 — the `abort-turn` record. Addressed by the thread's `threadId` OR by
   * the request id of the running turn (`POST /api/chat/abort/:threadId` and
   * `POST /api/chat/abort`): by thread, an idle thread is a no-op success and an
   * unknown one `THREAD_NOT_FOUND`; by request id, a missing id is `VALIDATION`
   * and an id with nothing running a no-op success. Either way the abort
   * cascades to child turns and clears the thread's queue, and the answer is a
   * confirmation — `aborted` plus `clearedTexts` — not the thread's state.
   *
   * M05 (`hnlgssmw`) — aborting a workflow thread is `WORKFLOW_THREAD_NO_TURN`,
   * not a no-op success: it has no turns, and stopping its sub-threads' work is
   * not a turn abort. A request-id abort never reaches one.
   *
   * 2.1.43 — the record resolves the gap the earlier `direct` cells left (an
   * agentic `direct` with no rendering): only `rest` renders the operation
   * (`POST /api/chat/abort`, `POST /api/chat/abort/:threadId`); the three other
   * cells are `n/a` with the record's reasons. The row names no rendering.
   */
  registerRow({
    name: 'abort_turn',
    summary:
      'Abort the running turn of a thread, addressed by threadId or by the running turn\'s request id. Answers a CONFIRMATION — { aborted, clearedTexts } — not the thread\'s state. Idempotent: nothing running is a no-op, not an error; an unknown thread is THREAD_NOT_FOUND, a workflow thread (it has no turns) WORKFLOW_THREAD_NO_TURN, a request-id abort without the id VALIDATION. Cascades to child turns and clears the queue.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      threadId: z.string().optional().describe('The thread whose running turn to abort.'),
      requestId: z.string().optional().describe('The request id of the running turn, instead of the thread.'),
    },
    errorCodes: ['THREAD_NOT_FOUND', 'VALIDATION', 'WORKFLOW_THREAD_NO_TURN'],
    sideEffects: ['db', 'ui-notify'],
    idempotent: true,
    channels: {
      internal: na(
        'moduł tury nie wnosi narzędzia agentowego: przerwanie zleca wołający spoza tury, który zna jej adres (UI albo klient trasy REST), a nie agent wewnątrz biegnącej tury',
      ),
      cli: na(CLI_NA_ABORT),
      mcp: na(
        'moduł tury nie wnosi narzędzia MCP; przerwanie z zewnątrz renderuje wyłącznie trasa REST, którą woła klient zlecający turę',
      ),
      rest: direct(),
    },
  });

  /**
   * 2.1.26 — the three M05 thread-catalogue rows (`create-thread`,
   * `delete-thread`, `list-threads`). Each is a human act in the UI rendered
   * only as its REST route under `/api/threads`; `internal`, `cli` and `mcp` are
   * `n/a` with the records' shared reason, and no tool renders them. Owners:
   * `ChatService.createThread` / `deleteThread` / `listThreads` behind
   * `routes/threads.ts`.
   */
  const THREAD_CATALOGUE_REASON = 'katalog wątków jest wewnętrzną sprawą interfejsu';
  const threadCatalogueChannels = {
    internal: na(THREAD_CATALOGUE_REASON),
    cli: na(THREAD_CATALOGUE_REASON),
    mcp: na(THREAD_CATALOGUE_REASON),
    rest: direct(),
  };

  registerRow({
    name: 'create_thread',
    summary:
      'Found a new conversation thread with the agent, at the user\'s request in the UI. It founds an agent thread only: a workflow thread is founded solely by the server process running a workflow run, and no request asks for one. A context other than chat or pages_reader is refused with VALIDATION: a brief or patch thread needs an existing artifact file, so the artifact kind\'s owner or the bubble dispatcher founds it, not this operation.',
    scope: 'project',
    mediation: 'human-mediated',
    inputSchema: {
      title: z.string().optional(),
      context_type: z.string().optional().describe("'chat' (default) or 'pages_reader'; any other value is VALIDATION."),
    },
    errorCodes: ['VALIDATION'],
    sideEffects: ['db', 'ui-notify'],
    idempotent: false,
    channels: threadCatalogueChannels,
  });

  registerRow({
    name: 'delete_thread',
    summary:
      'Delete the named conversation thread, at the user\'s request in the UI. A repeat hits a thread that no longer exists and is NOT_FOUND. Deleting a thread does not stop a turn running in it — abort_turn does.',
    scope: 'project',
    mediation: 'human-mediated',
    inputSchema: {
      threadId: z.string(),
    },
    errorCodes: ['NOT_FOUND'],
    sideEffects: ['db', 'ui-notify'],
    idempotent: true,
    channels: threadCatalogueChannels,
  });

  registerRow({
    name: 'list_threads',
    summary:
      'The project\'s threads for the user in the UI, most recently changed first. Without a window the list has 20 rows, so it never returns every thread at once. ' +
      'It carries the top-level threads of both kinds, conversations and workflow threads, side by side; child threads (a transagent banka, a workflow sub-thread) never.',
    scope: 'project',
    mediation: 'human-mediated',
    inputSchema: {
      limit: z.number().int().positive().optional().describe('Default 20.'),
      offset: z.number().int().nonnegative().optional(),
    },
    // The record's `kodyBledow: ["n/d"]` — the operation has no codes of its own.
    errorCodes: [],
    sideEffects: ['none'],
    idempotent: true,
    channels: threadCatalogueChannels,
  });

  // ── M17 Releases ──────────────────────────────────────────────────────────

  /**
   * Declared because of what "undeclared" costs on THIS server.
   *
   * `release-tools` is host-owned, so `toolAdmittedByProfile` takes the
   * permissive branch for anything the catalog does not know — the branch whose
   * stated reasoning is that an omission on this repo's own surface "means
   * nobody has written the catalog row yet, not that it is unknown". True, and
   * it is exactly why the row has to be written: until it is, the omission is
   * indistinguishable from a decision.
   *
   * What it cost: `release-tools` mounts on `ask` (row `Serwery: pula`) AND
   * on `brief` (row `Serwery` names it), the two profiles built to be unable
   * to mutate the specification. `release_create` writes a release row, stamps
   * every unreleased `entity_version`/`file_version` with its id, broadcasts,
   * and makes a git commit; `release_update` renames the latest release (until
   * 2.1.125 it could also sweep the unreleased queue into it). Both were reachable from a consulted
   * peer and from a brief-authoring turn — and 0.2.13 put `?profile=ask` into
   * the MCP config entry claude4spec generates for every project, so that peer is now
   * every editor the user opens.
   *
   * `read`/`write` here is the whole payload of these rows. The three readers
   * stay reachable from every profile, which is what they were; the two writers
   * become reachable only from a profile that admits `write` (`chat`, `patch`),
   * which is what they always should have been.
   *
   * 2.1.26 — each row follows its `spec-operation` record (`release-list`,
   * `release-show`, `release-diff`, `release-create`, `release-update`):
   * `errorCodes` is exactly the record's `kodyBledow` (the shared base
   * VALIDATION + RELEASE_NOT_FOUND opens every one of them), and `renderings`
   * is its `narzedzia` — `release-tools.<tool>` in both agentic channels.
   *
   * 2.1.125 — `release_create` and `release_update` declare
   * RELEASE_SLUG_CONFLICT (two names that slugify alike), as their records'
   * `kodyBledow` now do; `release_update` no longer declares
   * RELEASE_WORKFLOW_RUNNING — it never commits.
   */
  const releaseOp = (
    name: string,
    summary: string,
    dzialanie: 'read' | 'write',
    inputSchema: Record<string, z.ZodTypeAny>,
    sideEffects: Array<'none' | 'file' | 'db' | 'ui-notify'>,
    extraCodes: readonly string[] = [],
  ): void => {
    registerRow({
      name,
      summary,
      scope: 'project',
      mediation: 'direct',
      inputSchema,
      errorCodes: ['VALIDATION', 'RELEASE_NOT_FOUND', ...extraCodes],
      sideEffects,
      /**
       * 0.2.37 — a release write names and freezes a snapshot; the content it
       * captures comes off the specification, never out of the request. Nothing
       * for a caller to describe either way.
       */
      contentInput: 'n/a',
      idempotent: dzialanie === 'read',
      channels: {
        internal: direct(),
        // 2.1.11 — the three READERS render 1:1 as `c4s release-list` /
        // `release-show` / `release-diff` (server-delegating, through the REST
        // route's `view=operation`). The writers stay off the CLI: M11 is a read
        // client of the specification, and a shell-invocable release mutation is
        // a different risk profile from one behind an agent turn or the UI's own
        // button. 2.1.26: the reason is the records' `powody.cli`, verbatim.
        cli:
          dzialanie === 'read'
            ? direct()
            : na('bin `c4s` jest klientem odczytu i diagnostyki; stan release\'ów zmienia się przez kanały `mcp`, `rest` i `internal`'),
        mcp: direct(),
        rest: direct(),
      },
      renderings: { internal: [`release-tools.${name}`], mcp: [`release-tools.${name}`] },
    });
  };

  releaseOp('release_list', 'Releases newest-first, paginated. Answers `{ releases, total }` where `total` precedes limit/offset.', 'read', { ...paging }, ['none'], ['INVALID_PAGINATION']);
  /**
   * 2.1.118 (`zachowanie`): `release_show` takes `paths` and `slugs` with the
   * same rules, refusals and pathspec translation as `release_diff` — the
   * filters narrow what is READ — and a `projection: "presence"` that answers
   * existence and sizes without content, a filter item absent in the release
   * being a row `exists: false`. Entity rows of either projection carry
   * `rejected` when the payload upgrade refuses a step. The read may be cached,
   * keyed by the SHA of the release's commit-marker, never by the release name;
   * the state is the tree of that marker, so a commit without a new marker
   * does not change the answer.
   */
  releaseOp(
    'release_show',
    'One release by name (2.1.11: the only input identifier; a literal `current` / `initial` / `null` is RELEASE_NOT_FOUND): its identification surface (entity slugs and page paths present at the release), windowed per dimension. The state is read from git as the tree of the release\'s commit-marker; a cache, if any, is keyed by the marker\'s SHA, so a commit without a new release marker does not change the answer, also for the latest release. `paths` and `slugs` follow the same rules as in `release_diff`: the filters narrow what is read, not only the answer, and an item they name but the release does not hold is not an error. With `projection: "presence"` the rows are presence rows — a page with its size and section map, an entity with its size, no content and no payload — and a filter item absent in the release comes back `exists: false`. An entity whose payload upgrade is refused keeps its row, marked `rejected: { fromVersion, toVersion, reason }`, in either projection.',
    'read',
    {
      releaseName: z.string(),
      include: z.array(z.enum(['pages', 'entities'])).optional(),
      entityTypes: z.array(z.string()).optional(),
      paths: z
        .array(z.string())
        .optional()
        .describe("2.1.118 — single pages by FULL key `<rootId>/<relPath>`; requires 'pages' in `include`; narrows what is read, not only the response."),
      slugs: z
        .array(z.string())
        .optional()
        .describe('2.1.118 — bare slugs of the ONE type in `entityTypes`; narrows what is read, not only the response.'),
      projection: z.enum(['presence']).optional().describe('2.1.118 — `presence`: existence and sizes instead of identification, no content.'),
      limit: z.number().optional(),
      offset: z.number().optional(),
    },
    ['none'],
    [
      'INVALID_INCLUDE_FILTER',
      'INVALID_ENTITY_TYPES_FILTER',
      'CONFLICTING_FILTERS',
      'INVALID_PAGINATION',
      'RELEASE_CONTENT_UNAVAILABLE',
      'INVALID_PATHS_FILTER',
      'INVALID_SLUGS_FILTER',
    ],
  );
  /**
   * 0.2.86 — the row names the parameters the renderings actually take and the
   * M17 codes they raise. It used to declare `{ from, to }` and two generic
   * codes, which taught a reader of the catalog a call no channel accepts.
   * `roots` narrows the PAGES dimension only — asymmetric by design.
   * 0.2.102: `paths` (full page keys `<rootId>/<relPath>`) narrows it to single
   * pages; both filters refuse ids that are not page roots, and the page
   * entries carry `rootId` next to `path`.
   * 2.1.5: the sections of ONE page are addressed positionally by the section
   * window `sectionOffset` / `sectionLimit`, not by anchor — legal only with
   * exactly one element in `paths`, otherwise refused.
   * 2.1.118 (`zachowanie`): the filters narrow what is READ, not only the answer
   * (they become the git pathspecs), each file in scope is read, parsed and
   * migrated at most once per side of the window, and an entity whose payload
   * upgrade is refused comes back as a row marked `rejected`, never skipped.
   * `RELEASE_CONTENT_UNAVAILABLE` (a side whose release marker is in no ref's
   * history) is one of the record's codes.
   */
  releaseOp(
    'release_diff',
    'What changed between two releases — or, with `toReleaseName: "current"`, between a release and the working tree (committed and uncommitted work since the latest release) — per entity type and page root; a page entry carries `rootId` next to `path`. The filters narrow what is read, not only the answer: they become the git pathspecs, and each file in that scope is read, parsed and migrated at most once per side of the window. `paths` narrows the pages to single pages by full key `<rootId>/<relPath>`; with exactly one path, the sections of that page are addressed positionally by the section window `sectionOffset` / `sectionLimit`, not by anchor (a window without exactly one path is refused). The light map (`summaryOnly`) carries `sections` and `size` per page. An entity whose payload upgrade is refused comes back with its file-shaped payload and `rejected: { fromVersion, toVersion, reason }` — never skipped. An entity with `op: \'update\'` comes back as `hunks` `{ path, content }` (its changed lines with 3 lines of context), or with `entityView: \'full\'` as both full states; an update differing only in `createdAt`/`updatedAt` is not in the delta. An item cut by the response budget comes back `truncated: true` (an entity without `before`/`after` or with `hunks` cut from the end, a section with `content` cut as text) and the envelope carries `truncationHint`.',
    'read',
    {
      fromReleaseName: z.union([z.string(), z.null()]),
      toReleaseName: z.string(),
      include: z.array(z.enum(['pages', 'entities'])).optional(),
      entityTypes: z.array(z.string()).optional(),
      slugs: z
        .array(z.string())
        .optional()
        .describe('2.1.11 — bare slugs of the ONE type in `entityTypes`; narrows the entities dimension. 2.1.118: narrows what is read, not only the response — only these entity files are read.'),
      roots: z.array(z.string()).optional().describe('Narrows the pages dimension only; never entities.'),
      paths: z
        .array(z.string())
        .optional()
        .describe(
          "Single pages by FULL key `<rootId>/<relPath>` — one page file per element, no directory prefix. Pages dimension only; mutually exclusive with `roots`; requires 'pages' in `include`.",
        ),
      summaryOnly: z.boolean().optional(),
      limit: z.number().optional(),
      offset: z.number().optional(),
      sectionOffset: z.number().optional().describe('Section window start in the ONE page named by `paths`; positional.'),
      sectionLimit: z.number().optional().describe('Section window size; requires exactly one element in `paths`.'),
      entityView: z
        .enum(['changes', 'full'])
        .optional()
        .describe("2.1.193 — how an entity with `op: 'update'` is carried: `changes` (default) as `hunks`, `full` as `before`/`after`."),
    },
    ['none'],
    [
      'INVALID_INCLUDE_FILTER',
      'INVALID_ENTITY_TYPES_FILTER',
      'INVALID_SLUGS_FILTER',
      'CONFLICTING_FILTERS',
      'INVALID_PAGINATION',
      'INVALID_DIFF_RANGE',
      'INVALID_PATHS_FILTER',
      'INVALID_ROOTS_FILTER',
      'RELEASE_CONTENT_UNAVAILABLE',
    ],
  );
  releaseOp(
    'release_create',
    'Create a named release: assigns every unreleased entity_version and file_version row to it in one transaction, then commits the release to git and pushes the branch of that commit (gitSync, gitPush), in the one release sequence of every channel. Always manual.',
    'write',
    { name: z.string(), description: z.string() },
    ['db', 'file', 'ui-notify'],
    [
      'RELEASE_NAME_CONFLICT',
      'RELEASE_SLUG_CONFLICT',
      'RELEASE_NAME_RESERVED',
      'RELEASE_DESCRIPTION_REQUIRED',
      'RELEASE_DESCRIPTION_TOO_LONG',
      'RELEASE_WORKFLOW_RUNNING',
    ],
  );
  /**
   * 2.1.125 (M17 `6uqvirjb`) — work is never added to an existing release: the
   * row takes no `assignUnreleased`, and a call carrying it is refused with
   * VALIDATION. Renaming or re-describing commits nothing, so no
   * RELEASE_WORKFLOW_RUNNING.
   */
  releaseOp(
    'release_update',
    'Rename or re-describe the LATEST release. Older releases are frozen.',
    'write',
    {
      releaseName: z.string(),
      name: z.string().optional(),
      description: z.string().optional(),
    },
    ['db', 'ui-notify'],
    [
      'RELEASE_FROZEN',
      'RELEASE_NAME_CONFLICT',
      'RELEASE_SLUG_CONFLICT',
      'RELEASE_NAME_RESERVED',
      'RELEASE_DESCRIPTION_REQUIRED',
      'RELEASE_DESCRIPTION_TOO_LONG',
    ],
  );

  /**
   * 2.1.26 — `release_restore` (record `release-restore`): the REST route
   * `POST /api/releases/:name/restore`, triggered by the user in the UI. No
   * agent tool and no `c4s` command renders it — the record's reasons, verbatim.
   * The default scope restores the whole specification from the release's
   * snapshot; repeating it changes nothing but captures new `file_version`s.
   *
   * ASSUMPTION:dev-2611 — the record's only code is RELEASE_NOT_FOUND; the
   * route's partial scopes (`entity` / `page` without a target) also answer
   * VALIDATION, which the record does not list. Declared as the record says.
   */
  registerRow({
    name: 'release_restore',
    summary:
      "Restore the specification from the snapshot of the named release, on the user's decision. A repeated restore of the same release yields the same state.",
    scope: 'project',
    mediation: 'human-mediated',
    inputSchema: { releaseName: z.string() },
    errorCodes: ['RELEASE_NOT_FOUND'],
    sideEffects: ['file', 'db'],
    // The restored content comes off the release's snapshot, never out of the request.
    contentInput: 'n/a',
    idempotent: true,
    channels: {
      internal: na(
        'user-initiated: operacja nadpisuje bieżącą specyfikację cudzą, zamrożoną wersją, więc jej wyzwolenie samo w sobie jest decyzją (przegląd otwarty)',
      ),
      cli: na(
        'user-initiated: operacja nadpisuje bieżącą specyfikację cudzą, zamrożoną wersją, więc jej wyzwolenie samo w sobie jest decyzją (przegląd otwarty)',
      ),
      mcp: na(
        "narzędzie agentowe restore'u świadomie nie istnieje: nie było use case'u, który uzasadniałby oddanie tej decyzji agentowi (przegląd otwarty)",
      ),
      rest: direct(),
    },
  });

  /**
   * 2.1.46 — `shadow_diff` (record `shadow-diff`, M17 `jssreefn`): the
   * comparison of a shadow with the master, rendered only as the REST route
   * `GET /api/shadow-diff` (its own M17 router) for the Shadows tab of the
   * releases screen. Owning core: `ReleaseService.shadowDiff` →
   * `computeShadowDiff` (`release-shadow-diff.ts`). Read-only, no repository
   * lock, no budget; the `n/a` reasons are the record's `powody`, verbatim.
   * 2.1.97 (record `zachowanie`, M56 `r1eeccsx`): the answer for a shadow
   * without `supersededBy` carries `rejectSet` — the (id, tip SHA) pairs that
   * would vanish with it on a rejection; computed off the supersession of the
   * whole project shadow list (about n+1 git calls). A superseded shadow can
   * be compared, but neither accepted nor rejected. The row's fields are
   * unchanged by it.
   * 2.1.110 (record `zachowanie`, M56 `zafy2bde`): the answer carries
   * `planFiles` — the plan files the entry plan's flag exemption and the
   * exemption of a Run shadow's plans (set E) cover, on `merge-base..tip` in
   * both modes; plan files no exemption covers stay in `outsideSpecFiles`.
   * The row's fields are unchanged by it.
   * 2.1.116 (M28 `88mvpxhp`, M56 `1kvkuthm`): the entry plan (`plan`) and the
   * gate of the set E come from the `task` of the Remote Run record in the
   * shadow tip, read by the one rule of M55 `j8svkkoq` — the artifact of kind
   * `plan` of the Remote Run's project; a record without a readable `task`
   * gives no `plan`.
   * 2.1.121 (record `zasieg: workspace`, `adresowanie`, M56 `22u3o5bx`,
   * `jssreefn`): the subject is the repository, not a project — addressed by
   * `repoRoot` and the shadow id, the route lies outside the project prefix;
   * the delta is grouped by the projects of the repository the shadow
   * changes, with `releaseProjects` and `outsideProjectFiles`; `planFiles`
   * lists every plan file the shadow changes in the plans roots of the
   * repository's projects (no exemptions, no set E).
   * 2.1.149 (record `zachowanie`, M56 `pd86miv4`): beside `planFiles` the
   * answer carries `artifactFiles` — the patch and brief files the shadow
   * changes in the roots of kinds `patches` and `briefs` of the repository's
   * projects, computed the same way; plans, patches and briefs never enter a
   * project group. Both lists describe the preview and gate nothing. The
   * row's fields are unchanged by it.
   */
  const SHADOW_DIFF_UI_ONLY = 'w tej iteracji wyłącznie podgląd w interfejsie; renderowanie agentowe odłożone (przegląd otwarty)';
  registerRow({
    name: 'shadow_diff',
    summary:
      "What the projects of the repository become once a shadow is accepted — the delta of the trial merge (`merge`), or `merge-base..tip` with the conflicted paths (`shadow-only`), grouped by the projects the shadow changes, with the projects the acceptance releases in.",
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {
      repoRoot: z.string().describe('The absolute root of the repository holding the shadow — as the shadow list names it.'),
      ref: z.string().describe('The shadow id — the ref name without the refs/runs/ prefix, e.g. `<runId>/work`.'),
    },
    errorCodes: ['SHADOW_NOT_FOUND', 'GIT_UNAVAILABLE', 'VALIDATION'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: na(SHADOW_DIFF_UI_ONLY),
      cli: na(SHADOW_DIFF_UI_ONLY),
      mcp: na(SHADOW_DIFF_UI_ONLY),
      rest: direct(),
    },
  });

  /**
   * 2.1.98 — `shadow_conflict` (record `shadow-conflict`, M56 `m3ygqn8g`): the
   * conflict preview of one file of one shadow — its conflict hunks off the
   * trial merge of HEAD with the tip computed at the read — rendered only as
   * the REST route `GET /api/shadow-conflict` (M56's own router) for the
   * conflict list of the Shadows tab. Owning core:
   * `ReleaseService.shadowConflict` → `computeShadowConflict`
   * (`release-shadow-conflict.ts`). Read-only, no repository lock, no budget
   * and no truncation (its one channel renders the whole preview); refuses
   * before reading the file's content, never with an empty result. Addressed
   * by the shadow id and the conflicted file's path; one target. The `n/a`
   * reasons are the record's `powody`, verbatim.
   * 2.1.121 (`zasieg: workspace`, M56 `22u3o5bx`): addressed by `repoRoot`
   * as well; the route lies outside the project prefix.
   */
  registerRow({
    name: 'shadow_conflict',
    summary:
      "The conflict hunks of one file from the trial merge of a shadow with the master — the base, master (ours) and shadow (theirs) lines of each region where both changed the content differently; a conflict that is not a content conflict carries its kind alone. Addressed by the repository, the shadow id and the conflicted file's path; refuses before reading the content, never with an empty result; no budget, no truncation.",
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {
      repoRoot: z.string().describe('The absolute root of the repository holding the shadow — as the shadow list names it.'),
      ref: z.string().describe('The shadow id — the ref name without the refs/runs/ prefix, e.g. `<runId>/work`.'),
      path: z.string().describe("The conflicted file's path, as in the comparison's conflicts."),
    },
    errorCodes: ['SHADOW_NOT_FOUND', 'SHADOW_CONFLICT_NOT_FOUND', 'GIT_UNAVAILABLE', 'VALIDATION'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: na(SHADOW_DIFF_UI_ONLY),
      cli: na(SHADOW_DIFF_UI_ONLY),
      mcp: na(SHADOW_DIFF_UI_ONLY),
      rest: direct(),
    },
  });

  /**
   * 2.1.106 — `shadow_file_diff` (record `shadow-file-diff`, M56 `pxj5amp1`):
   * the preview of one file outside the specification of one shadow — its
   * diff between the merge-base and the tip, the project whose directory
   * holds the path — rendered only as the REST route
   * `GET /api/shadow-file-diff` (M56's own router) for the outside-spec banner
   * of the Shadows tab. Owning core: `ReleaseService.shadowFileDiff` →
   * `computeShadowFileDiff` (`release-shadow-file-diff.ts`). Read-only, no
   * repository lock, no budget and no truncation (its one channel renders the
   * whole preview); refuses before reading the file's content, never with an
   * empty result. Addressed by the shadow id and the path of a file outside
   * the specification; one target. The `n/a` reasons are the record's
   * `powody`, verbatim.
   * 2.1.110 (M56 `upfhq49v`, endpoint `get-api-shadow-file-diff`): the path
   * may also be one of the comparison's `planFiles` — the preview of a plan
   * file; `SHADOW_FILE_NOT_FOUND` is a path outside both lists.
   * 2.1.121 (`zasieg: workspace`, M56 `22u3o5bx`, `upfhq49v`): addressed by
   * `repoRoot` as well, outside the project prefix; the list is
   * `outsideProjectFiles` (outside the roots of the repository's projects).
   * 2.1.139 (record `shadow-file-diff`, M56 `pxj5amp1`, `upfhq49v`): the path
   * may also be one of `projects[].files` of a group of a project with a code
   * root — diffed on the sides of the comparison's delta (HEAD and the
   * trial-merge result in `merge` mode, the merge-base and the tip in
   * `shadow-only`); the answer names its left side (`left`).
   * `SHADOW_FILE_NOT_FOUND` is a path outside all three lists.
   * 2.1.149 (record `shadow-file-diff`, M56 `pxj5amp1`, `upfhq49v`): the path
   * may also be one of the comparison's `artifactFiles` — a patch or brief
   * file, diffed `merge-base..tip` like `outsideProjectFiles` and
   * `planFiles`. `SHADOW_FILE_NOT_FOUND` is a path outside all four lists.
   */
  registerRow({
    name: 'shadow_file_diff',
    summary:
      "The diff of one file outside the roots of the repository's projects, of one plan file, of one patch or brief file or of one file of a code root, that a shadow changes — between the merge-base and the shadow's tip, or, for a file of a code root, between the sides of the comparison (HEAD and the trial-merge result in merge mode) — its left side, its status (added, modified, deleted, renamed with the source path), the hunks with context lines, or a binary-file mark, and the workspace project whose directory holds the path. Read-only, takes no lock and touches neither HEAD, the index nor the working tree. Addressed by the repository, the shadow id and a path of the comparison's outsideProjectFiles, planFiles, artifactFiles or projects[].files of a group with a code root; refuses before reading the content, never with an empty result; no budget, no truncation.",
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {
      repoRoot: z.string().describe('The absolute root of the repository holding the shadow — as the shadow list names it.'),
      ref: z.string().describe('The shadow id — the ref name without the refs/runs/ prefix, e.g. `<runId>/work`.'),
      path: z
        .string()
        .describe(
          "The path of a file outside the roots of the repository's projects, of a plan file, of a patch or brief file or of a file of a code root, as in the comparison's outsideProjectFiles, planFiles, artifactFiles or projects[].files of a group with a code root.",
        ),
    },
    errorCodes: ['SHADOW_NOT_FOUND', 'SHADOW_FILE_NOT_FOUND', 'GIT_UNAVAILABLE', 'VALIDATION'],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: na(SHADOW_DIFF_UI_ONLY),
      cli: na(SHADOW_DIFF_UI_ONLY),
      mcp: na(SHADOW_DIFF_UI_ONLY),
      rest: direct(),
    },
  });

  /**
   * 2.1.47 — `accept_shadow` (record `accept-shadow`, M17 `aae2vgem`): a shadow
   * merged into the master and ended as a new release in one step, rendered
   * only as the REST route `POST /api/shadow-accept` (M17's third own router)
   * for the accept window of the Shadows tab. Owning core:
   * `ReleaseService.acceptShadow` → `acceptShadow` (`release-accept-shadow.ts`).
   * Not idempotent: a repeated call meets an accepted shadow (an ancestor of
   * HEAD) or a moved HEAD and is refused. The `n/a` reasons are the record's
   * `powody`, verbatim. 2.1.91 (record `zachowanie`, M56 `nk344dz5`): the push
   * of the merge commit stands outside the sequence — its result rides the
   * answer's `gitPush`, and its failure is not a failure of the operation.
   * 2.1.106 (record `zachowanie`, M56 `88o6tt2w`): a Run's shadow may also
   * carry the flag of execution of its entry plan without a refusal — the
   * merge commit brings it in. 2.1.113: also its entry plan changed in its
   * body (injected anchors included) or its `title`; `applied: false`, another
   * header key, a deletion and a move of the entry plan are refused.
   * 2.1.110 (record `zachowanie`, M56 `qiujabss`, `spu71m1a`): a Run's shadow
   * may also carry, without a refusal, added or modified plan files in the
   * `plans` roots of the Run's project and of the workspace projects lying in
   * the Run's repository (set E); the merge commit brings them in, their
   * changes are marked by origin, not intercepted. A collision in E (a plan
   * with a pending change on the master) and the other changes of other
   * projects (a page, an entity, the deletion of a plan other than the entry
   * plan) are refused. The row's summary names the plan files.
   * 2.1.121 (record `zasieg: workspace`, `adresowanie`, `zachowanie`, M56
   * `aae2vgem`, `rnwev4kg`): addressed by `repoRoot` and the shadow id, the
   * route lies outside the project prefix; one merge ends with releases in
   * every project of `releaseProjects` (or the Remote Run's project as a
   * stand-in), one merge commit and one push. The gate admits any change in
   * the roots of the repository's projects (no plan exemptions, no set E);
   * `ACCEPT_OUTSIDE_PROJECTS` replaces `ACCEPT_OUTSIDE_SPEC`, and
   * `ACCEPT_PROJECT_NOT_READY` / `ACCEPT_NO_RELEASE_PROJECT` are new.
   */
  const ACCEPT_SHADOW_UI_ONLY = 'w tej iteracji wyłącznie interfejs; kanał agenta i wiersz poleceń odłożone (przegląd otwarty)';
  registerRow({
    name: 'accept_shadow',
    summary:
      'Accept a shadow with one merge of the previewed tip SHA that ends with new releases in every project whose release content it changes (or, with none, in the Remote Run\'s project) — one act on a human\'s command; every failure before the first release transaction commits rolls the repository and the version logs of all touched projects back. Any change in the roots of the repository\'s projects is admitted, plan and patch files of other projects included, and the record directories of the Run and of its ancestors; the merge commit brings them in. One merge commit carries the markers of all releases; its push follows outside the sequence: its result is reported in gitPush, and a failed push does not fail the acceptance.',
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {
      repoRoot: z.string().describe('The absolute root of the repository holding the shadow — as the shadow list names it.'),
      ref: z.string().describe('The shadow id — the ref name without the refs/runs/ prefix, e.g. `<runId>/work`.'),
      name: z.string().describe('The name of the releases accepting the shadow — non-empty, unique in every release project, not reserved.'),
      description: z.string().describe('The description of the releases — non-empty, at most 500 characters after trim.'),
      expectedTipSha: z.string().describe('The shadow tip SHA the preview was computed on — the SHA that is merged.'),
      expectedHeadSha: z.string().describe('The HEAD SHA the preview was computed on.'),
    },
    errorCodes: [
      'VALIDATION',
      'RELEASE_NAME_CONFLICT',
      'RELEASE_NAME_RESERVED',
      'RELEASE_DESCRIPTION_REQUIRED',
      'RELEASE_DESCRIPTION_TOO_LONG',
      'GIT_UNAVAILABLE',
      'SHADOW_NOT_FOUND',
      'ACCEPT_BUSY',
      'ACCEPT_NO_BRANCH',
      'ACCEPT_SUPERSEDED',
      'ACCEPT_PROJECT_NOT_READY',
      'ACCEPT_NO_RELEASE_PROJECT',
      'ACCEPT_STALE',
      'ACCEPT_DIRTY',
      'ACCEPT_OUTSIDE_PROJECTS',
      'ACCEPT_RELEASES_IN_SHADOW',
      'ACCEPT_CONFLICTS',
      'ACCEPT_FAILED',
      'ACCEPT_ABORT_FAILED',
    ],
    sideEffects: ['file', 'db', 'ui-notify'],
    idempotent: false,
    contentInput: 'n/a',
    channels: {
      internal: na(ACCEPT_SHADOW_UI_ONLY),
      cli: na(ACCEPT_SHADOW_UI_ONLY),
      mcp: na(ACCEPT_SHADOW_UI_ONLY),
      rest: direct(),
    },
  });
  /**
   * 2.1.97 — `reject_shadow` (record `reject-shadow`, M56 `a6jfkb91`): the
   * previewed shadow and the ancestors of its chain whose only end it is,
   * deleted from the remote and locally in one step, on a human's command —
   * rendered only as the REST route `POST /api/shadow-reject` (M56's own
   * router) for the reject window of the Shadows tab. Owning core:
   * `ReleaseService.rejectShadow` → `rejectShadow` (`release-reject-shadow.ts`)
   * over M28 `deleteShadowRefs`. The repository lock refuses when taken, no
   * release mutex, no release; an agent turn is no refusal, the Runs registry
   * is not consulted. Not idempotent: a repeated call meets a shadow whose ref
   * is gone (`SHADOW_NOT_FOUND`). Irreversible from the catalog — no operation
   * restores a deleted ref. The `n/a` reasons are the record's `powody`, verbatim.
   * 2.1.121 (`zasieg: workspace`, M56 `22u3o5bx`, `r1eeccsx`): addressed by
   * `repoRoot` (in the body) and the shadow id, outside the project prefix;
   * the reject set is read off the repository's one shadow list.
   */
  const REJECT_SHADOW_UI_ONLY = 'w tej iteracji wyłącznie interfejs; kanał agenta i wiersz poleceń odłożone (przegląd otwarty)';
  registerRow({
    name: 'reject_shadow',
    summary:
      "Reject a shadow: delete the previewed shadow and the ancestors of its chain whose only end it is from the remote and locally, on a human's command — only the previewed (id, tip SHA) pairs, first on the upstream's remote in one atomic SHA-conditioned push, then locally in one transaction. A taken repository lock is a refusal, not a wait; an agent turn is no refusal; the Runs registry is not consulted. No release is created; no operation restores a deleted ref.",
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {
      repoRoot: z.string().describe('The absolute root of the repository holding the shadow — as the shadow list names it.'),
      ref: z.string().describe('The shadow id — the ref name without the refs/runs/ prefix, e.g. `<runId>/work`.'),
      expectedTipSha: z.string().describe('The tip SHA of the rejected shadow the preview was computed on.'),
      expectedRejectSet: z
        .array(z.object({ id: z.string(), tipSha: z.string() }))
        .describe("The whole rejection set from the preview's rejectSet, the rejected shadow included; only these pairs are deleted."),
    },
    errorCodes: [
      'VALIDATION',
      'GIT_UNAVAILABLE',
      'SHADOW_NOT_FOUND',
      'REJECT_BUSY',
      'REJECT_NO_BRANCH',
      'REJECT_SUPERSEDED',
      'REJECT_STALE',
      'REJECT_FAILED',
    ],
    sideEffects: ['file', 'ui-notify'],
    idempotent: false,
    contentInput: 'n/a',
    channels: {
      internal: na(REJECT_SHADOW_UI_ONLY),
      cli: na(REJECT_SHADOW_UI_ONLY),
      mcp: na(REJECT_SHADOW_UI_ONLY),
      rest: direct(),
    },
  });
  /**
   * 2.1.64 — `run_remote` (record `run-remote`, M55 `veec5qxa`): dispatch a Run
   * to a runner host and return before it finishes — the catalog's first
   * asynchronous operation (its state is a separate read). Owning core:
   * `runRemote` (`src/server/runs/run-remote.ts`), rendered in `internal`
   * by `run-tools.run_remote` and, 2.1.109 (M55 `7afo6tc0`), on `rest` by
   * `POST /api/runs` — the brief input from the `Implement` window of a
   * Codebase project; the rule that Run operations have only the internal
   * channel is gone. 2.1.115 (M55 `7afo6tc0`): both REST shapes come from the
   * window where the workflow engine starts (`workflow-run-place`) — the brief
   * when the `Implement` action at a brief opens it. 2.1.116 (M55 `ffb3rhrs`, `7afo6tc0`): one shape of
   * the first order for every workflow on both channels — a Remote Run executes a workflow run only.
   * 2.1.121 (M55 `ffb3rhrs`, `co15xdon`): no `inputProjectId` — the artifact lies in the Remote Run's
   * project — and the start commit of the whole project precedes the push of the current branch.
   * Workspace scope (the Run's subject is the whole
   * workspace), agent-mediated (it costs a remote agent turn), effect `db` (the
   * Runs registry row), not idempotent (every call mints a new runId). The
   * `n/a` reasons are the record's `powody`, verbatim.
   */
  registerRow({
    name: 'run_remote',
    summary: RUN_REMOTE_SUMMARY,
    scope: 'workspace',
    mediation: 'agent-mediated',
    inputSchema: RUN_REMOTE_INPUT_SCHEMA,
    errorCodes: [...RUN_REMOTE_ERROR_CODES],
    sideEffects: ['db'],
    idempotent: false,
    channels: {
      internal: direct(),
      // 2.1.193 (M55 `7afo6tc0`, cli-command `run-remote`): `c4s run-remote`, delegating to `POST /api/runs`.
      cli: direct(),
      mcp: na('konsument zewnętrzny nie zleca pracy na cudzej maszynie'),
      // 2.1.193: one REST route, `post-api-runs`, for the first order and the continuation.
      rest: direct(),
    },
    renderings: { internal: ['run-tools.run_remote'] },
  });
  /**
   * 2.1.64 — `get_run` (record `get-run`, M55 `veec5qxa`): the read of the
   * asynchronous pattern `run_remote` opens — the Run's concise state (never
   * logs) and where its shadow `<runId>/work` stands (2.1.121: on the
   * repository's one shadow list, reviewed on the workspace Shadows screen). Owning core:
   * `getRun` (`src/server/runs/run-read.ts`), rendered only in `internal` by
   * `run-tools.get_run`. Workspace scope, direct mediation, idempotent. The
   * `n/a` reasons are the record's `powody`, verbatim.
   *
   * 2.1.198 — effect `db` (was `none`): restoring the registry row from the
   * Run record and remembering the final state write a derived index in the
   * workspace database; neither the Run's state, nor a thread, nor the
   * specification change. 2.2.8 (brief §4.2): cell `remote-runs:read`, the
   * companion of `run_remote` — the `db` effect is the derived index a read
   * admits, and a companion stays in plan mode, so plan mode's cell modifier
   * (M44 `sf7rtxwi`) keeps it in the turn.
   */
  registerRow({
    name: 'get_run',
    summary: GET_RUN_SUMMARY,
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: RUN_ID_INPUT_SCHEMA,
    // 2.1.116: `RUN_RECORD_UNREADABLE` joins the codes of `get-run` only.
    errorCodes: [...GET_RUN_ERROR_CODES],
    sideEffects: ['db'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na('odczyt stanu z terminala nie ma jeszcze komendy: stan Remote Runu pokazuje jego strona, a komenda jest otwartym rozszerzeniem, nie wykluczeniem'),
      mcp: na('konsument zewnętrzny nie zleca pracy na cudzej maszynie, więc nie ma własnych Remote Runów do odczytania'),
      // 2.1.111: the reason is the record's new `powody.rest`; 2.1.124: the UI reads the state through `list_runs`.
      rest: na('stan dla UI podaje `list_runs`, także dla jednego Remote Runu (filtr `runId`), więc osobna trasa nie miałaby konsumenta'),
    },
    renderings: { internal: ['run-tools.get_run'] },
  });
  /**
   * 2.1.64 — `cancel_run` (record `cancel-run`, M55 `veec5qxa`): cancel a Run;
   * a repeated call and a finished Run return it unchanged (the runner's
   * idempotence). Owning core: `cancelRun` (`src/server/runs/run-read.ts`),
   * rendered only in `internal` by `run-tools.cancel_run`. Workspace scope,
   * direct mediation, effect `db` (the registry row restored from the
   * record), idempotent. The `n/a` reasons are the record's `powody`, verbatim.
   * 2.1.111 (endpoint `post-api-runs-run-id-cancel`): also `rest` direct —
   * `POST /api/runs/:runId/cancel`. 2.1.116 (M55 `92k7635u`): for any Remote
   * Run of the route's project. The cancel is two-phase, so `idempotencja` is
   * `warunkowa` (`'conditional'`): outside `running` a repeat returns the
   * Remote Run unchanged, in `running` a second call escalates to a hard stop.
   * `RUN_HOST_PROTOCOL_MISMATCH` joins the codes (`g9939pj0`).
   * 2.1.124 (endpoint `post-api-workspace-runs-run-id-cancel`): a second REST
   * route, `POST /api/workspace/runs/:runId/cancel`, for any Remote Run of the
   * registry whatever its project; the `cli`/`mcp` reasons name the windows of
   * the application.
   */
  registerRow({
    name: 'cancel_run',
    summary: CANCEL_RUN_SUMMARY,
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: RUN_ID_INPUT_SCHEMA,
    errorCodes: [...RUN_READ_ERROR_CODES],
    sideEffects: ['db'],
    idempotent: 'conditional',
    channels: {
      internal: direct(),
      cli: na('anulowanie z terminala nie ma jeszcze komendy: operator anuluje Remote Run z ekranów Remote Runów, a komenda jest otwartym rozszerzeniem, nie wykluczeniem'),
      mcp: na('konsument zewnętrzny nie zleca pracy na cudzej maszynie, więc nie ma własnych Remote Runów do anulowania'),
      // restEndpoints: `post-api-runs-run-id-cancel`, `post-api-workspace-runs-run-id-cancel`.
      rest: direct(),
    },
    renderings: { internal: ['run-tools.cancel_run'] },
  });
  /**
   * 2.1.124 — `list_runs` (record `list-runs`, M55): one window of the
   * workspace's Remote Runs, newest first, with the state of each and the
   * status of its shadow (dto `remote-run-row`). Owning core: `listRuns`
   * (`src/server/runs/run-list.ts`), rendered only on `rest` by
   * `GET /api/workspace/runs` (endpoint `get-api-workspace-runs`) for the
   * `workspace-runs` screen. Workspace scope, direct mediation, effect `none`,
   * idempotent; a refused row is the row's `readError`, never a refusal of the
   * list: `INVALID_ARGS` refuses the list, and 2.1.193 `RUN_RECORD_PENDING` —
   * declared by this operation — is a row's code only. The `n/a` reasons are the
   * record's `powody`, verbatim.
   */
  registerRow({
    name: 'list_runs',
    summary: "Podaje okno Remote Runów workspace'u od najnowszego, ze stanem każdego i statusem jego cienia.",
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {
      limit: z.number().int().min(1).max(200).optional().describe('At most this many rows, 1–200; default 50.'),
      before: z.string().optional().describe('Only the Remote Runs strictly older than this runId — the cursor of the next window.'),
      runId: z.string().optional().describe('Only the row of this Remote Run.'),
    },
    errorCodes: [...LIST_RUNS_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: na('agent czyta Remote Run po runId, który zlecił; listy agentowi faza 1 nie daje'),
      cli: na('lista ma konsumenta tylko w ekranie aplikacji'),
      mcp: na('lista ma konsumenta tylko w ekranie aplikacji'),
      rest: direct(),
    },
  });

  /**
   * 2.1.114 — `run_workflow` (record `run-workflow`, M66 `vk0kul02`, M43
   * `l3admit0`: the fourth form of a turn ordered as an operation — a workflow
   * run). Owning core: `startWorkflowRun` (`src/server/workflows/loop.ts`).
   * Project scope, agent-mediated (it costs the turns of the run's roles),
   * effects file (the run file) · db (the workflow thread) · ui-notify, not
   * idempotent. Rendered on `rest` (`POST /api/workflow-runs`) and `cli`
   * (`c4s run-workflow`); `internal` and `mcp` are `n/a` with the record's
   * reasons, verbatim.
   *
   * 2.2.18 (M44 `sf7rtxwi`): no plan-mode step and no `PLAN_MODE_DELEGATION_DENIED`
   * — the plan-mode turn modifier takes the tool off a turn in plan mode. A new
   * start runs: the description read and the availability conditions, the
   * settings validation, the loop lock, the start commit, the entry node.
   *
   * 2.2.43 (M66 `vk0kul02`, `yevhwzus`, brief §1.14/§1.15): a start or a resume
   * at a busy repository with `queue` is admitted as a start-queue entry and the
   * operation also returns then (`deferred: { ahead }`, `threadId` absent for a
   * new start); the `dispatch-tools` rendering always asks for the queue. An
   * exit without start is delivered to the dispatcher (`not-started`). New code
   * `WORKFLOW_RUN_DEFERRED` (a run with a live entry), declared right after
   * `WORKFLOW_RUNNING`. Channel availability is unchanged.
   */
  registerRow({
    name: 'run_workflow',
    summary: RUN_WORKFLOW_SUMMARY,
    scope: 'project',
    mediation: 'agent-mediated',
    inputSchema: RUN_WORKFLOW_INPUT_SCHEMA,
    errorCodes: [...RUN_WORKFLOW_ERROR_CODES],
    sideEffects: ['file', 'db', 'ui-notify'],
    idempotent: false,
    contentInput: 'n/a',
    channels: {
      // 2.1.193 (M66 `vk0kul02`, `8icfbtzp`): `internal` direct — `dispatch-tools.run_workflow`,
      // with an explicit `project` (the dispatch variant of `project-addressing`).
      internal: direct(),
      cli: direct(),
      mcp: na('konsument zewnętrzny nie startuje przebiegu workflow; robi to człowiek z aplikacji albo z terminala, a w Remote Runie proces komendą'),
      rest: direct(),
    },
    renderings: { internal: ['dispatch-tools.run_workflow'] },
  });
  /**
   * 2.1.114 — `stop_workflow` (record `stop-workflow`, M66 `wkck84tf`): sets
   * the stop marker of the run's loop and aborts the turn of its sub-thread in
   * progress; a run without a loop in process comes back unchanged. Owning
   * core: `requestLoopRunStop` (`src/server/workflows/run-state.ts`). Project
   * scope, direct, effect db, idempotent. Rendered on `rest`
   * (`POST /api/workflow-runs/:id/stop`) and `cli` (`c4s stop-workflow`).
   *
   * 2.2.43 (M66 `ewp8o2w6`): it also cancels a start-queue entry whose dequeue
   * has not begun (`cancelled: true`); a head past its decided start gets the
   * stop marker and `cancelTooLate: true`. The states returned unchanged include
   * `not-started`. Channel availability is unchanged.
   */
  registerRow({
    name: 'stop_workflow',
    summary: STOP_WORKFLOW_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: STOP_WORKFLOW_INPUT_SCHEMA,
    errorCodes: [...STOP_WORKFLOW_ERROR_CODES],
    sideEffects: ['db'],
    idempotent: true,
    channels: {
      // 2.1.193 (M66 `vk0kul02`): `internal` direct — `dispatch-tools.stop_workflow`.
      internal: direct(),
      cli: direct(),
      mcp: na('konsument zewnętrzny nie zatrzymuje przebiegu workflow; robi to człowiek z wątku workflow albo z terminala'),
      rest: direct(),
    },
    renderings: { internal: ['dispatch-tools.stop_workflow'] },
  });
  /**
   * 2.1.198 — `get_run_overview` (record `get-run-overview`, M66 `vk0kul02`):
   * the overview of a workflow run — its node instances with status and size,
   * their results within a path scope, explicit truncation over the budget.
   * Owning core: `runOverview` (`src/server/workflows/run-overview.ts`). Class
   * `read` — a read of a workflow run is `read`, not `runs` (M43 `l3route0`).
   * Every tool of `workflow-tools` has its row (M43 `p3th8bt4`, no exception
   * for the pin-mounted engine tools); M66's guarantee (`8icfbtzp`) is that
   * none leaves the run: this one reads only the node's run. Project
   * scope, direct, effect `none`, idempotent, single-target. `internal` direct
   * (`workflow-tools.get_run_overview`, the run from the step pin), `cli` direct
   * (`c4s run-overview`), `rest` direct (`GET /api/workflow-runs/:id`, endpoint
   * `get-api-workflow-runs-id`); `mcp` `n/a` with the record's reason, verbatim.
   * `internal` also renders as `dispatch-tools.get_run_overview` (explicit
   * `project` and run; its codes `WORKFLOW_RUN_NOT_DISPATCHED` and
   * `PROJECT_NOT_READY`).
   *
   * Response budget (M66 `vk0kul02`, 2.2.10): every run operation that
   * returns content — `get-run-overview`, `get-run-diff`, `get-run-input` and
   * `get-my-step` — is under the core read budget rule (M39 `b7dg3xq2`,
   * `m39budg01`). The cut of this row is its own record's; `get_run_input`
   * applies the artifact read contract's (M36 `0htz88vj`); `get_my_step` has
   * none (see its row).
   *
   * 2.2.43 (M66 `vk0kul02`, brief §1.14/§1.15): a run without a file (a start-queue
   * entry or its trace) returns the header alone — `id`, `state` and
   * `queuePosition` or `queueExit`, no `cursor`, empty `nodes`.
   */
  registerRow({
    name: 'get_run_overview',
    summary: GET_RUN_OVERVIEW_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: GET_RUN_OVERVIEW_INPUT_SCHEMA,
    errorCodes: [...GET_RUN_OVERVIEW_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: direct(),
      mcp: na('konsument zewnętrzny nie czyta przebiegów workflow; człowiek czyta przegląd z terminala albo z aplikacji'),
      rest: direct(),
    },
    renderings: { internal: ['workflow-tools.get_run_overview', 'dispatch-tools.get_run_overview'] },
  });
  /**
   * 2.1.198 — `get_run_diff` (record `get-run-diff`, M66 `vk0kul02`): the
   * change a workflow run brought to the commit repository, whole or for one
   * node instance. Owning core: `runDiff` (`src/server/workflows/run-diff.ts`).
   * Class `read`, project scope, direct, effect `none`, idempotent,
   * single-target. `internal` direct (`workflow-tools.get_run_diff`, the run
   * from the step pin), `cli` direct (`c4s run-diff`), `rest` direct
   * (`GET /api/workflow-runs/:id/diff`, endpoint
   * `get-api-workflow-runs-id-diff`); `mcp` `n/a` with the record's reason.
   *
   * Response budget (M66 `vk0kul02`, 2.2.10): like `get-run-overview`,
   * `get-run-input` and `get-my-step`, under the core read budget rule (M39
   * `b7dg3xq2`, `m39budg01`); the cut is this record's own.
   */
  registerRow({
    name: 'get_run_diff',
    summary: GET_RUN_DIFF_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: GET_RUN_DIFF_INPUT_SCHEMA,
    errorCodes: [...GET_RUN_DIFF_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: direct(),
      mcp: na('konsument zewnętrzny nie czyta przebiegów workflow; człowiek czyta różnicę z terminala albo z aplikacji'),
      rest: direct(),
    },
    renderings: { internal: ['workflow-tools.get_run_diff'] },
  });
  /**
   * 2.2.10 — `get_run_input` (record `get-run-input`, M66 `vk0kul02`): the
   * header of the run's input artifact and — by the artifact read contract —
   * its content, outline or hits, read at the run's start commit (`baseSha`),
   * so its `hash` never changes during the run. Class `read`, project scope,
   * direct, effect `none`, idempotent, single-target. `internal` direct
   * (`workflow-tools.get_run_input`, the run and its input from the step pin);
   * `mcp`, `rest` and `cli` `n/a` with the record's reasons, verbatim. Codes
   * `INPUT_NOT_FOUND` (the artifact is absent at `baseSha`) and the contract's
   * `INVALID_ARGUMENT` and `CONTENT_CHANGED`. Cell `workflow-runs:read`; M66's
   * guarantee for the engine tools (`8icfbtzp`) is that none leaves the run:
   * this one reads only the input of the node's own run, at its start commit,
   * and writes nothing. The input schema is the tool's own (the seven
   * parameters of the contract).
   *
   * Response budget (M66 `vk0kul02`, 2.2.18): `get-run-input` is one of the run
   * operations under the core read budget rule (M39 `b7dg3xq2`, `m39budg01`),
   * with `get-run-overview`, `get-run-diff` and `get-my-step`; its cut is the
   * artifact read contract's (M36 `0htz88vj`) — no cut of its own.
   */
  registerRow({
    name: 'get_run_input',
    summary: GET_RUN_INPUT_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: GET_RUN_INPUT_INPUT_SCHEMA,
    errorCodes: [...GET_RUN_INPUT_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na(
        'wejście przebiegu czyta agent węzła, a przebieg bierze z przypięcia, które ma tylko podwątek węzła; człowiek czyta artefakt wejścia odczytem jego kindu',
      ),
      mcp: na('wejście przebiegu czyta agent węzła, a przebieg bierze z przypięcia, które ma tylko podwątek węzła'),
      rest: na(
        'wejście przebiegu czyta agent węzła, a przebieg bierze z przypięcia, które ma tylko podwątek węzła; aplikacja czyta artefakt wejścia trasą jego kindu',
      ),
    },
    renderings: { internal: ['workflow-tools.get_run_input'] },
  });
  /**
   * 2.2.10 — `get_my_step` (record `get-my-step`, M66 `vk0kul02`): the node's
   * own instance — its path, the node, the elements of the enclosing `forEach`
   * lists, the loop round and the latest accepted result. The run and the
   * instance come from the thread's step pin; the run file is read from the
   * working tree. Class `read`, project scope, direct, effect `none`,
   * idempotent, single-target, no parameters, no error code (`n/d`: without the
   * pin the tool is not in the turn — M66 `8icfbtzp`). `internal` direct
   * (`workflow-tools.get_my_step`); `mcp`, `rest` and `cli` `n/a` with the
   * record's reasons, verbatim. Cell `workflow-runs:read`; M66's guarantee for
   * the engine tools (`8icfbtzp`) is that none leaves the run: this one reads
   * only the node's own instance of its run and writes nothing.
   *
   * Response budget (M66 `vk0kul02`, 2.2.18): `get-my-step` is one of the run
   * operations under the core read budget rule (M39 `b7dg3xq2`, `m39budg01`),
   * with `get-run-overview`, `get-run-diff` and `get-run-input`, but has no cut
   * of its own: its answer concerns one instance, so it comes back whole even
   * when the previous attempt's result is over the budget (M39 `vqtf2exp`) —
   * no cut and no retry hint.
   */
  registerRow({
    name: 'get_my_step',
    summary: GET_MY_STEP_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: {},
    errorCodes: [...GET_MY_STEP_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na(
        'przydział czyta agent węzła, a instancję bierze z przypięcia, które ma tylko podwątek węzła; człowiek czyta instancję przeglądem przebiegu',
      ),
      mcp: na('przydział czyta agent węzła, a instancję bierze z przypięcia, które ma tylko podwątek węzła'),
      rest: na(
        'przydział czyta agent węzła, a instancję bierze z przypięcia, które ma tylko podwątek węzła; aplikacja czyta instancję przeglądem przebiegu',
      ),
    },
    renderings: { internal: ['workflow-tools.get_my_step'] },
  });
  /**
   * 2.2.10 — `submit_result` (record `submit-result`, M66 `vk0kul02`): the
   * node's hand-over of its instance's result, which the run's loop writes into
   * the run file after the turn. Project scope, direct, effect `file`, not
   * idempotent, content `literal` (`dosłowny`), single-target. The instance and
   * the result schema come from the thread's step pin. A result against the
   * schema is no refusal (`{ accepted: false, problems }`); a second valid
   * result in the same turn is `RESULT_ALREADY_SUBMITTED` and the result
   * accepted before stays as it was (`../workflows/role-results.ts`).
   * `internal` direct (`workflow-tools.submit_result`); `mcp`, `rest` and `cli`
   * `n/a` with the record's reasons, verbatim.
   *
   * Class: the record has the cell `workflow-runs:write` (subject
   * `workflow-runs`, action `write`); the gate's temporary class adapter
   * (`operationClassOf`, `profiles.ts`) reads any write outside plans and
   * briefs as class `write` — which covers the instance's result in the run
   * file. It is not `runs`
   * (that class orders and stops a run, and the sub-thread withholds it), and
   * the class never decides whether the tool is in the turn: `workflow-tools`
   * is mounted by the pin outside the row's cells (M44 `7q3ny9bb`), so the
   * profile gate and the plan-mode list exempt it
   * (`../services/pin-mounted-servers.ts`). M66's guarantee for the engine
   * tools (`8icfbtzp`) is that none leaves the run: this one hands the result
   * to the engine in the server's memory, the loop writes it into the run file
   * after the turn, and neither changes the project content.
   *
   * Verified against 2.2.18 (record `submit-result`): every field above and
   * the channel reasons in the row below match the record verbatim.
   */
  registerRow({
    name: 'submit_result',
    summary: SUBMIT_RESULT_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: SUBMIT_RESULT_INPUT_SCHEMA,
    errorCodes: [...SUBMIT_RESULT_ERROR_CODES],
    sideEffects: ['file'],
    idempotent: false,
    contentInput: 'literal',
    channels: {
      internal: direct(),
      cli: na('wynik oddaje agent węzła w swojej turze, a instancję bierze z przypięcia, które ma tylko podwątek węzła'),
      mcp: na('wynik oddaje agent węzła w swojej turze, a instancję bierze z przypięcia, które ma tylko podwątek węzła'),
      rest: na('wynik oddaje agent węzła w swojej turze, a instancję bierze z przypięcia, które ma tylko podwątek węzła'),
    },
    renderings: { internal: ['workflow-tools.submit_result'] },
  });
  /**
   * 2.2.10 — `validate_result` (record `validate-result`, M66 `vk0kul02`): the
   * node's check of a draft result against the same schema `submit_result`
   * uses — the one of the node instance's pin — without handing it over. It
   * answers every problem at once; an empty list means `submit_result` will
   * accept the draft. A draft against the schema is the operation's result,
   * not a refusal, and without the pin the tool is not in the turn (M66
   * `8icfbtzp`), so the row has no error code (`n/d`). The call never ends the
   * node and writes nothing: cell `host:read`, direct, effect `none`, idempotent,
   * single-target. `internal` direct (`workflow-tools.validate_result`);
   * `mcp`, `rest` and `cli` `n/a` with the record's reasons, verbatim.
   *
   * 2.2.18 (record `validate-result`, `zachowanie`): szkic niezgodny ze
   * schematem jest wynikiem operacji, a nie odmową, a brak przypięcia zdejmuje
   * narzędzie z tury, więc operacja nie ma stanu, w którym odmawia. So
   * `errorCodes` stays empty (`kodyBledow: n/d`) — no code carries a refusal
   * for a missing pin. The summary is the record's `podsumowanie`, verbatim;
   * the cell, effect, idempotency, rules and channel reasons match the record.
   *
   * Scope: the record says `workspace` (subject `host`); DECISION: the row is
   * `project`, as the brief and the other engine tools of `workflow-tools` —
   * the node's pin names one run in one project (patch filed to the record).
   */
  registerRow({
    name: 'validate_result',
    summary: VALIDATE_RESULT_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: VALIDATE_RESULT_INPUT_SCHEMA,
    errorCodes: [...VALIDATE_RESULT_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na(
        'szkic wyniku sprawdza agent węzła przed oddaniem wyniku, a schemat bierze z przypięcia, które ma tylko podwątek węzła',
      ),
      mcp: na(
        'szkic wyniku sprawdza agent węzła przed oddaniem wyniku, a schemat bierze z przypięcia, które ma tylko podwątek węzła',
      ),
      rest: na(
        'szkic wyniku sprawdza agent węzła przed oddaniem wyniku, a schemat bierze z przypięcia, które ma tylko podwątek węzła',
      ),
    },
    renderings: { internal: ['workflow-tools.validate_result'] },
  });

  registerCodeRootOperations();
  registerCodeWriteOperations();
  registerImplementationToolOperations();
  registerCodeSpecProjectsOperations();
  registerWorkflowDescriptionOperations();
  registerWorkflowListOperation();
  registerWorkflowNodeTypesOperation();
  registerWorkflowTemplateOperations();
}

/**
 * 2.1.149 (M66 `vk0kul02`, `t7abl151`, spec-operation
 * `list-workflow-node-types`) — the client projection of the registry of node
 * types: the kind, the body field and the fragment of the card field „Pola” of
 * every type, and the shared `$defs` of the description envelope. Class
 * `read`, workspace scope, direct, effect `none`, idempotent, single-target
 * (the whole registry), no error code (`n/d`). Rendered on `rest` alone
 * (`GET /api/workflow-node-types`, endpoint `get-api-workflow-node-types`);
 * `internal`, `cli` and `mcp` are `n/a` with the record's `powody`, verbatim.
 * Owning core: `listWorkflowNodeTypes`
 * (`src/server/workflows/node-types-projection.ts`).
 */
function registerWorkflowNodeTypesOperation(): void {
  registerRow({
    name: 'list_workflow_node_types',
    summary: LIST_WORKFLOW_NODE_TYPES_SUMMARY,
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {},
    errorCodes: [...LIST_WORKFLOW_NODE_TYPES_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: na(
        'agent edytora pisze opis według formatu opisu, a błędy reguł dostaje w zwrotce zapisu, więc projekcja służy tylko rysowaniu grafu, panelu ustawień węzła i drzewa instancji',
      ),
      cli: na('terminal nie rysuje grafu ani panelu ustawień węzła'),
      mcp: na('konsument zewnętrzny nie rysuje grafu opisu ani drzewa instancji'),
      rest: direct(),
    },
  });
}

/**
 * 2.1.129 (M69 `30fesxaa`) — the two operations of the workflow template
 * catalog, called from the empty state of the graph view, both rendered on
 * `rest` alone (`/api/workflow-templates`); `internal`, `cli` and `mcp` are
 * `n/a` with the records' `powody`, verbatim. Owning cores:
 * `listWorkflowTemplates` and `importWorkflowTemplate`
 * (`src/server/workflow-templates/workflow-templates.ts`).
 */
function registerWorkflowTemplateOperations(): void {
  const CLI = 'import szablonu jest krokiem zakładania projektu w interfejsie, nie w terminalu';
  const MCP = 'zewnętrzny harness nie zakłada projektów Workflow w v1';
  /**
   * spec-operation `list-workflow-templates`: class `read`, workspace scope,
   * direct, effect `none`, idempotent, multiplicity batch, no code of its own,
   * the rule `echo-free` (excluded: it does not mutate).
   */
  registerRow({
    name: 'list_workflow_templates',
    summary: WFT.LIST_WORKFLOW_TEMPLATES_SUMMARY,
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {},
    errorCodes: [...WFT.LIST_WORKFLOW_TEMPLATES_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: na(
        'szablon wybiera człowiek w stanie pustym grafu; agent edytora workflowu pisze opis od zera albo zmienia zaimportowany',
      ),
      cli: na(CLI),
      mcp: na(MCP),
      rest: direct(),
    },
  });

  /**
   * spec-operation `import-workflow-template`: class `write`, project scope,
   * human-mediated, effect `file`, not idempotent, single-target, guard `n/d`
   * (an existing file is a refusal), content `n/d`, the rules `echo-free`,
   * `error-code-once` and `operation-only-write`.
   */
  registerRow({
    name: 'import_workflow_template',
    summary: WFT.IMPORT_WORKFLOW_TEMPLATE_SUMMARY,
    scope: 'project',
    mediation: 'human-mediated',
    inputSchema: WFT.IMPORT_WORKFLOW_TEMPLATE_INPUT_SCHEMA,
    errorCodes: [...WFT.IMPORT_WORKFLOW_TEMPLATE_ERROR_CODES],
    sideEffects: ['file'],
    contentInput: 'n/a',
    idempotent: false,
    channels: {
      internal: na(
        'agent edytora workflowu tworzy opis operacją zapisu opisu; wybór szablonu jest decyzją autora w stanie pustym grafu',
      ),
      cli: na(CLI),
      mcp: na(MCP),
      rest: direct(),
    },
  });
}

/**
 * 2.1.129 (M66 `j50xaclv`, `vk0kul02`, spec-operation `list-workflows`) — the
 * list of the workspace's workflows matching an artifact kind, each with its
 * availability in the current project and its settings declarations. Class
 * `read`, workspace scope, direct, effect `none`, idempotent, code
 * `INVALID_ARGS`, the rules `echo-free` and `explicit-addressing`. Rendered on
 * `rest` alone (`GET /api/workflows`, endpoint `get-api-workflows`); `internal`,
 * `cli` and `mcp` are `n/a` with the record's `powody`, verbatim. Owning core:
 * `listWorkflows` (`src/server/workflows/workflow-list.ts`).
 */
function registerWorkflowListOperation(): void {
  registerRow({
    name: 'list_workflows',
    summary: LIST_WORKFLOWS_SUMMARY,
    scope: 'workspace',
    mediation: 'direct',
    inputSchema: {
      kind: z.string().describe('The key of the artifact kind of the workflow input: plans, briefs or patches.'),
    },
    errorCodes: [...LIST_WORKFLOWS_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: na('agent w wątku nie wybiera workflowu do startu; identyfikator projektu Workflow dostaje od człowieka'),
      cli: na('komenda startu przyjmuje identyfikator projektu Workflow podany przez człowieka, a listę do wyboru pokazuje okno startu'),
      mcp: na('konsument zewnętrzny nie startuje przebiegu workflow, więc nie wybiera go z listy'),
      rest: direct(),
    },
  });
}

/**
 * 2.1.129 (M70 `robuufo2`, spec-operation `get-workflow-description`) — the
 * read of the project's workflow description from its working state, with its
 * hash and the errors of the workflow registry's rules. Class `read`, project
 * scope, direct, effect `none`, idempotent, no error code of its own (`n/d`),
 * the rule `echo-free` (excluded: it does not mutate). Rendered in `internal`
 * by the `workflow-description-tools` server and in `rest` as the graph view's
 * route (`GET /api/workflow-description`); `cli` and `mcp` are `n/a` with the
 * record's `powody`, verbatim. Owning core: `readWorkflowDescription`
 * (`src/server/workflow-description/workflow-description.ts`).
 */
function registerWorkflowDescriptionOperations(): void {
  registerRow({
    name: 'get_workflow_description',
    summary: WFD.GET_WORKFLOW_DESCRIPTION_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: WFD.GET_WORKFLOW_DESCRIPTION_INPUT_SCHEMA,
    errorCodes: [...WFD.GET_WORKFLOW_DESCRIPTION_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na('opis czyta człowiek na grafie, a agent narzędziem w wątku edytora workflowu'),
      mcp: na('zewnętrzny harness nie pracuje z opisem workflowu w v1'),
      rest: direct(),
    },
    renderings: { internal: [`${WFD.WORKFLOW_DESCRIPTION_TOOLS_SERVER}.get_workflow_description`] },
  });

  /**
   * 2.1.129 (M70 `robuufo2`, `kf1l3e46`, spec-operation
   * `update-workflow-description`) — the write of the whole description file:
   * class `write`, project scope, agent-mediated, effect `file`, idempotent,
   * guard `expectedHash` required, content literal. Rendered in `internal` alone
   * (`workflow-description-tools`); `cli`, `mcp` and `rest` are `n/a` with the
   * record's `powody`, verbatim. Owning core: `updateWorkflowDescription`
   * (`src/server/workflow-description/workflow-description.ts`).
   */
  registerRow({
    name: 'update_workflow_description',
    summary: WFD.UPDATE_WORKFLOW_DESCRIPTION_SUMMARY,
    scope: 'project',
    mediation: 'agent-mediated',
    inputSchema: WFD.UPDATE_WORKFLOW_DESCRIPTION_INPUT_SCHEMA,
    errorCodes: [...WFD.UPDATE_WORKFLOW_DESCRIPTION_ERROR_CODES],
    sideEffects: ['file'],
    contentInput: 'literal',
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na('opis zmienia agent w wątku edytora workflowu, a nie człowiek w terminalu'),
      mcp: na('zewnętrzny harness nie edytuje opisu workflowu w v1'),
      rest: na('graf jest tylko do odczytu, a edycja opisu z interfejsu jest odłożona'),
    },
    renderings: { internal: [`${WFD.WORKFLOW_DESCRIPTION_TOOLS_SERVER}.update_workflow_description`] },
  });

  /**
   * 2.1.198 (M70 `robuufo2`, `xcty4v13`, spec-operation `get-workflow-overview`)
   * — the overview of the description: its shape without the node fields'
   * values, with the hash and the rule errors assigned to nodes. Class `read`,
   * project scope, direct, effect `none`, idempotent, single-target (the project
   * has exactly one description), no code of its own (`n/d`), the rule
   * `echo-free` excluded (it does not mutate). Rendered in `internal` alone
   * (`workflow-description-tools`); `cli`, `mcp` and `rest` are `n/a` with the
   * record's `powody`, verbatim. The tool's adapter is not implemented yet:
   * `buildWorkflowDescriptionToolsServer` leaves the rendering out.
   */
  registerRow({
    name: 'get_workflow_overview',
    summary: WFD.GET_WORKFLOW_OVERVIEW_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: WFD.GET_WORKFLOW_OVERVIEW_INPUT_SCHEMA,
    errorCodes: [...WFD.GET_WORKFLOW_OVERVIEW_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na('opis czyta człowiek na grafie, a agent narzędziem w wątku edytora workflowu'),
      mcp: na('zewnętrzny harness nie pracuje z opisem workflowu w v1'),
      rest: na('widok grafu czyta pełny opis trasą odczytu pełnego i rysuje cały graf'),
    },
    renderings: { internal: [`${WFD.WORKFLOW_DESCRIPTION_TOOLS_SERVER}.get_workflow_overview`] },
  });

  /**
   * 2.1.198 (M70 `robuufo2`, `9lmguown`, spec-operation `get-workflow-nodes`) —
   * the full content of the named nodes, with the file's hash. Class `read`,
   * project scope, direct, effect `none`, idempotent, batch over a list of node
   * ids; the rule `echo-free` excluded (it does not mutate). Rendered in
   * `internal` alone; `cli`, `mcp` and `rest` are `n/a` with the record's
   * `powody`, verbatim. The tool's adapter is not implemented yet.
   */
  registerRow({
    name: 'get_workflow_nodes',
    summary: WFD.GET_WORKFLOW_NODES_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: WFD.GET_WORKFLOW_NODES_INPUT_SCHEMA,
    errorCodes: [...WFD.GET_WORKFLOW_NODES_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na('opis czyta człowiek na grafie, a agent narzędziem w wątku edytora workflowu'),
      mcp: na('zewnętrzny harness nie pracuje z opisem workflowu w v1'),
      rest: na('widok grafu czyta pełny opis trasą odczytu pełnego i rysuje cały graf'),
    },
    renderings: { internal: [`${WFD.WORKFLOW_DESCRIPTION_TOOLS_SERVER}.get_workflow_nodes`] },
  });

  /**
   * 2.1.198 (M70 `robuufo2`, `xcty4v13`, `9lmguown`, spec-operation
   * `edit-workflow-description`) — the point edit: a transactional batch of
   * operations addressed by node id, field path, container and edge. Class
   * `write`, project scope, agent-mediated, effect `file`, guard `expectedHash`
   * required, batch, content literal (`set`, `addNode`) and differential
   * (`textEdit`) — `literal+diff`. Idempotence is conditional: the batch is as
   * idempotent as its operations (record `powody.idempotencja`). Rendered in
   * `internal` alone; `cli`, `mcp` and `rest` are `n/a` with the record's
   * `powody`, verbatim. The tool's adapter is not implemented yet.
   */
  registerRow({
    name: 'edit_workflow_description',
    summary: WFD.EDIT_WORKFLOW_DESCRIPTION_SUMMARY,
    scope: 'project',
    mediation: 'agent-mediated',
    inputSchema: WFD.EDIT_WORKFLOW_DESCRIPTION_INPUT_SCHEMA,
    errorCodes: [...WFD.EDIT_WORKFLOW_DESCRIPTION_ERROR_CODES],
    sideEffects: ['file'],
    contentInput: 'literal+diff',
    idempotent: 'conditional',
    channels: {
      internal: direct(),
      cli: na('opis zmienia agent w wątku edytora workflowu, a nie człowiek w terminalu'),
      mcp: na('zewnętrzny harness nie edytuje opisu workflowu w v1'),
      rest: na('graf jest tylko do odczytu, a edycja opisu z interfejsu jest odłożona'),
    },
    renderings: { internal: [`${WFD.WORKFLOW_DESCRIPTION_TOOLS_SERVER}.edit_workflow_description`] },
  });
}

/**
 * 2.1.93 (M64 `ygpbjnpf`, spec-operation `list-code-spec-projects`) — the one
 * read M64 owns: the specification projects of the current code project, each
 * with one status, and the workspace's candidates. Project scope, direct, class
 * `read`, effect `none`, idempotent, no error code of its own (`n/d`), the
 * rules `error-code-once` and `echo-free` (excluded: it does not mutate). It
 * feeds only the settings card and the briefs view of the code project, so it
 * is rendered on `rest` alone (`GET /api/code-spec-projects`); the `n/a`
 * reasons are the record's `powody`, verbatim. Owning core:
 * `listCodeSpecProjects` (`src/server/code-spec-projects/list-code-spec-projects.ts`).
 * 2.1.116: the entries carry no `confirmed` field any more (the spec projects
 * need no confirmation on the machine) — behaviour of the owning core; no
 * catalog field changes.
 */
function registerCodeSpecProjectsOperations(): void {
  // 2.1.121 (M64 `ygpbjnpf`): the list feeds the settings card and the brief window.
  const UI_ONLY = 'zasila wyłącznie kartę ustawień i okno briefu projektu kodu';
  registerRow({
    name: 'list_code_spec_projects',
    summary:
      "Zwraca projekty specyfikacji bieżącego projektu kodu i kandydatów z workspace'u, dla karty ustawień i okna briefu.",
    scope: 'project',
    mediation: 'direct',
    inputSchema: {},
    errorCodes: [],
    sideEffects: ['none'],
    idempotent: true,
    channels: { internal: na(UI_ONLY), cli: na(UI_ONLY), mcp: na(UI_ONLY), rest: direct() },
  });

  /**
   * 2.1.95 (M64 `ygpbjnpf`) — the reads of the code project's agent over
   * its declared specification projects: class `read` (they write nothing),
   * project scope, direct mediation, effect none, idempotent, `internal` direct
   * on the `code-tools` server; `cli`, `mcp` and `rest` are `n/a` with the
   * records' `powody`, verbatim. Owning core: `code-spec-projects/spec-project-reads.ts`.
   *
   * 2.1.121: three reads over RELEASED states — `get_spec_project_scope` (also
   * `rest` direct: `GET /api/code-spec-projects/:specProject/scope`, for the
   * brief window), `spec_project_release_diff` and `spec_project_release_show`.
   * Removed: `list_spec_project_briefs` and `get_spec_project_brief`.
   */
  const agentRead = (
    name: string,
    summary: string,
    inputSchema: OperationDeclaration['inputSchema'],
    errorCodes: readonly string[],
    reasons: { cli: string; mcp: string; rest: string | null },
  ) =>
    registerRow({
      name,
      summary,
      scope: 'project',
      mediation: 'direct',
      inputSchema,
      errorCodes: [...errorCodes],
      sideEffects: ['none'],
      idempotent: true,
      channels: {
        internal: direct(),
        cli: na(reasons.cli),
        mcp: na(reasons.mcp),
        rest: reasons.rest === null ? direct() : na(reasons.rest),
      },
      renderings: { internal: [`${CODE.CODE_TOOLS_SERVER}.${name}`] },
    });
  /**
   * 2.1.121 (M64 `ygpbjnpf`, spec-operation `get-spec-project-scope`) — the
   * releases and page roots of a declared spec project, for the brief window
   * (`rest`) and the code project's agent (`internal`). The `n/a` reasons are
   * the record's `powody`, verbatim (its `<inline_mention>` of `release-list`
   * read as the canonical name).
   */
  const SCOPE_ELSEWHERE =
    "odczyt dla okna briefu i tury agenta projektu kodu; wołający spoza nich czyta release'y w projekcie specyfikacji operacją release_list";
  agentRead(
    'get_spec_project_scope',
    CODE.GET_SPEC_PROJECT_SCOPE_SUMMARY,
    CODE.GET_SPEC_PROJECT_SCOPE_INPUT_SCHEMA,
    CODE.GET_SPEC_PROJECT_SCOPE_ERROR_CODES,
    { cli: SCOPE_ELSEWHERE, mcp: SCOPE_ELSEWHERE, rest: null },
  );
  const DIFF_ELSEWHERE =
    'operacja jest odczytem z tury agenta projektu kodu; wołający spoza tej tury czyta deltę w projekcie specyfikacji operacją release_diff';
  agentRead(
    'spec_project_release_diff',
    CODE.SPEC_PROJECT_RELEASE_DIFF_SUMMARY,
    CODE.SPEC_PROJECT_RELEASE_DIFF_INPUT_SCHEMA,
    CODE.SPEC_PROJECT_RELEASE_DIFF_ERROR_CODES,
    { cli: DIFF_ELSEWHERE, mcp: DIFF_ELSEWHERE, rest: DIFF_ELSEWHERE },
  );
  /**
   * 2.1.118 (M64 `ygpbjnpf`, spec-operation `spec-project-release-show`) — the
   * agent read of the state: `release_show` in the spec project's context;
   * 2.1.121: the release is required (no current-state branch). Same row shape
   * as the other reads; the `n/a` reasons are the record's `powody`, verbatim
   * (its `<inline_mention>` of `release-show` read as the canonical name).
   */
  const SHOW_ELSEWHERE =
    'operacja jest odczytem z tury agenta projektu kodu; wołający spoza tej tury czyta stan w projekcie specyfikacji operacją release_show albo odczytem stron i encji';
  agentRead(
    'spec_project_release_show',
    CODE.SPEC_PROJECT_RELEASE_SHOW_SUMMARY,
    CODE.SPEC_PROJECT_RELEASE_SHOW_INPUT_SCHEMA,
    CODE.SPEC_PROJECT_RELEASE_SHOW_ERROR_CODES,
    { cli: SHOW_ELSEWHERE, mcp: SHOW_ELSEWHERE, rest: SHOW_ELSEWHERE },
  );
}

/**
 * 2.1.89 (M62 `m62l3ops`, M43 `l3admit0`) — the eight reads of the code root:
 * their subject is the content of the project's code root (its files and their
 * history in the repository), which M43's admission criterion now names, so
 * they are catalog rows. All `read` class, `project` scope, `direct`
 * mediation, effect `none`, idempotent. Rendered in `internal` by the
 * `code-tools` server; `get_code_file` is `direct` in `rest` too (the preview
 * route — rendered by its owner unit, not here). Owning core: `CodeRootReader`
 * (`src/server/code-root/code-root-reader.ts`). The `n/a` reasons are the
 * records' `powody`, verbatim.
 */
function registerCodeRootOperations(): void {
  const HARNESS = 'zewnętrzny harness ma własny dostęp plikowy do kodu';
  const UI_FILE_ONLY = 'UI w wersji pierwszej pokazuje samą treść pliku';
  const row = (
    name: string,
    summary: string,
    inputSchema: OperationDeclaration['inputSchema'],
    errorCodes: readonly string[],
    rest: ReturnType<typeof direct>,
  ) =>
    registerRow({
      name,
      summary,
      scope: 'project',
      mediation: 'direct',
      inputSchema,
      errorCodes: [...errorCodes],
      sideEffects: ['none'],
      idempotent: true,
      channels: { internal: direct(), cli: na(HARNESS), mcp: na(HARNESS), rest },
      renderings: { internal: [`${CODE.CODE_TOOLS_SERVER}.${name}`] },
    });

  row(
    'list_code_tree',
    CODE.LIST_CODE_TREE_SUMMARY,
    CODE.LIST_CODE_TREE_INPUT_SCHEMA,
    CODE.LIST_CODE_TREE_ERROR_CODES,
    na('drzewo w UI daje fasada korzenia, a nie renderowanie tej operacji'),
  );
  // 2.1.106 (record `zachowanie`): the answer carries `hash`, sha256 of the raw
  // bytes of the whole file — also for a line window; with `ref`, of the version
  // at that ref, and then not an `expectedHash` input of the code write tools
  // (`CodeRootReader.getFile`).
  row('get_code_file', CODE.GET_CODE_FILE_SUMMARY, CODE.GET_CODE_FILE_INPUT_SCHEMA, CODE.GET_CODE_FILE_ERROR_CODES, direct());
  row('search_code', CODE.SEARCH_CODE_SUMMARY, CODE.SEARCH_CODE_INPUT_SCHEMA, CODE.SEARCH_CODE_ERROR_CODES, na(UI_FILE_ONLY));
  row('list_code_refs', CODE.LIST_CODE_REFS_SUMMARY, CODE.LIST_CODE_REFS_INPUT_SCHEMA, CODE.LIST_CODE_REFS_ERROR_CODES, na(UI_FILE_ONLY));
  row(
    'list_code_commits',
    CODE.LIST_CODE_COMMITS_SUMMARY,
    CODE.LIST_CODE_COMMITS_INPUT_SCHEMA,
    CODE.LIST_CODE_COMMITS_ERROR_CODES,
    na(UI_FILE_ONLY),
  );
  row('get_code_commit', CODE.GET_CODE_COMMIT_SUMMARY, CODE.GET_CODE_COMMIT_INPUT_SCHEMA, CODE.GET_CODE_COMMIT_ERROR_CODES, na(UI_FILE_ONLY));
  // 2.1.95 (M62 `hi30kf0r`): `code-tools` is built from these rows in catalog
  // order, so blame stands before diff, as in `szablon-tooling-code-tools`.
  row('get_code_blame', CODE.GET_CODE_BLAME_SUMMARY, CODE.GET_CODE_BLAME_INPUT_SCHEMA, CODE.GET_CODE_BLAME_ERROR_CODES, na(UI_FILE_ONLY));
  // 2.2.38 (spec-operation `get-code-diff`): `from` + optional `to` — omitted
  // means the working tree of the code roots (untracked files as `A`, root
  // exclusions and `.gitignore` left out, index and HEAD untouched); summary,
  // schema and codes come from `code-tools-schema.ts`.
  row('get_code_diff', CODE.GET_CODE_DIFF_SUMMARY, CODE.GET_CODE_DIFF_INPUT_SCHEMA, CODE.GET_CODE_DIFF_ERROR_CODES, na(UI_FILE_ONLY));
}

/**
 * 2.1.134 (M65 `g6kq8zug`, M43 `l3route0`) — the four code write operations
 * of the brief implementation (spec-operations `write-code-file`,
 * `smart-replace`, `move-code-file`, `delete-code-file`). M65 is their core
 * (first posture of L3): they change files of the code root within the pin of
 * the node instance, not the specification content. Class `write` — they
 * write the project's content (M43 `l3route0`) — so the profile gate of
 * `brief_implementation` (`read`, `write`, `brief`, M65 `pj3hrslu`) admits
 * them by their records. All `project` scope, `direct` mediation, effect
 * `file`, single-target. Rendered in `internal` alone, by the
 * `implementation-tools` server; `cli`, `mcp` and `rest` are `n/a` with the
 * records' `powody`, verbatim. Owning core: `CodeWriter`
 * (`src/server/implementations/code-write.ts`). The rules are in
 * `operation-rules.ts`.
 */
function registerCodeWriteOperations(): void {
  const CLI = 'CLI jest klientem REST, a REST kodu nie zapisuje';
  const MCP = 'zewnętrzny harness ma własny dostęp plikowy do kodu';
  const REST = 'interfejs nie zapisuje kodu, podgląd kodu jest tylko do odczytu';
  const row = (
    name: string,
    summary: string,
    inputSchema: OperationDeclaration['inputSchema'],
    errorCodes: readonly string[],
    contentInput: ContentInputMode,
    idempotent: boolean,
  ) =>
    registerRow({
      name,
      summary,
      scope: 'project',
      mediation: 'direct',
      inputSchema,
      errorCodes: [...errorCodes],
      sideEffects: ['file'],
      contentInput,
      idempotent,
      channels: { internal: direct(), cli: na(CLI), mcp: na(MCP), rest: na(REST) },
      renderings: { internal: [`implementation-tools.${name}`] },
    });

  // Guard required; content literal; idempotent (identical content is `unchanged`).
  row(
    'write_code_file',
    CODE_WRITE.WRITE_CODE_FILE_SUMMARY,
    CODE_WRITE.WRITE_CODE_FILE_INPUT_SCHEMA,
    CODE_WRITE.WRITE_CODE_FILE_ERROR_CODES,
    'literal',
    true,
  );
  // Guard optional; content differential; not idempotent (a repeat misses its `find`).
  row(
    'smart_replace',
    CODE_WRITE.SMART_REPLACE_SUMMARY,
    CODE_WRITE.SMART_REPLACE_INPUT_SCHEMA,
    CODE_WRITE.SMART_REPLACE_ERROR_CODES,
    'diff',
    false,
  );
  // Guard `n/d` (the tool hands the primitive the source's hash itself); content `n/d`; not idempotent.
  row(
    'move_code_file',
    CODE_WRITE.MOVE_CODE_FILE_SUMMARY,
    CODE_WRITE.MOVE_CODE_FILE_INPUT_SCHEMA,
    CODE_WRITE.MOVE_CODE_FILE_ERROR_CODES,
    'n/a',
    false,
  );
  // Guard `n/d`; content `n/d`; idempotent (a missing file is `unchanged`).
  row(
    'delete_code_file',
    CODE_WRITE.DELETE_CODE_FILE_SUMMARY,
    CODE_WRITE.DELETE_CODE_FILE_INPUT_SCHEMA,
    CODE_WRITE.DELETE_CODE_FILE_ERROR_CODES,
    'n/a',
    true,
  );
}

/**
 * 2.2.10 (M43 `p3th8bt4`, M44 `3f5ej79s`) — the rows of the last host tools
 * that had none: `implementation-tools`'s `list_commands`, `run_command` and
 * `get_dependencies`. Every host `mcp-tool` record is pointed at by a
 * `spec-operation` record, with no exception, and a host tool without a record
 * has no cell, so the profile gate does not admit it (`profile-gate.ts`).
 * Without these rows the gate would drop the command tools and
 * `get_dependencies` from every `brief_implementation` node.
 *
 * 2.2.8 (brief §4.3; spec-operations `list-commands`, `run-command`,
 * `get-dependencies`) — the rows follow their records, field for field:
 * - `list_commands` — cell `commands:read`: the command set granted by the
 *   mount point (the run's set, never the configuration file); an empty set
 *   is an empty list; effect `none`, idempotent, no code (`n/d`).
 *   2.2.18 (record `list-commands`, `zachowanie`): pusty zestaw daje pustą
 *   listę, nie odmowę, a brak przyznanego zestawu zdejmuje narzędzie z tury,
 *   więc operacja nie ma stanu, w którym odmawia. So `errorCodes` stays empty
 *   (`kodyBledow: n/d`). The summary is the record's `podsumowanie`, verbatim.
 * - `run_command` — cell `commands:dispatch`: runs one command of the granted
 *   set in the project directory, with the time limit, the cut output and the
 *   kill of the process tree on interruption (M68 `0gigzc06`); effect `file`
 *   (content `n/a`), not idempotent, code `COMMAND_NOT_AVAILABLE` for an id
 *   outside the set. A command without a program is a result field
 *   (`exitCode` 127), not a refusal.
 *   2.2.47 (record `run-command`; M68 `3jem3087`, `0gigzc06`, `ek6cb95o`,
 *   `nr8w64oi`): input `id` plus optional `args` (values of the command's
 *   params by name, string | string[]); codes `COMMAND_NOT_AVAILABLE`,
 *   `INVALID_ARGUMENT` (a value refused before start) and
 *   `COMMAND_SHELL_UNAVAILABLE` (a command with params without `sh`). The
 *   result is `{ id, run, exitCode, timedOut, timeoutCause, output,
 *   truncated, lines, durationMs, passed, executionId }`; `echo-free` has the
 *   exclusion `run` (`operation-rules.ts`).
 *   2.2.47: a cut result carries `truncationHint`, the ready `get_command_output` call.
 * - `get_command_output` (2.2.47, record `get-command-output`) — cell
 *   `commands:read`, companion of `run_command`: reads the calling thread's
 *   retained output by `executionId` through the M39 text-read core; effect
 *   `none`, idempotent, codes `COMMAND_OUTPUT_NOT_AVAILABLE` and
 *   `INVALID_ARGUMENT`; no version guard (the output is immutable).
 *   2.2.47 (record `list-commands`): each item of `commands[]` is `{ id, kind,
 *   run, timeoutSeconds, params[] }`, a param `{ name, description, required,
 *   default?, multiple?, pattern? }`, `params: []` for a command without.
 * - `get_dependencies` — cell `sources:read`: the units the pinned unit
 *   depends on (the list from the run file), each with title, goal, status
 *   and the commit SHA of a committed unit only (status and SHA from the git
 *   trailers `C4s-Workflow-Run` + `C4s-Step`, M65 `lkj9nvd6`); effect `none`,
 *   idempotent, no code (`n/d`): it takes no parameter, so by
 *   `reachable-error-code` (M43 `2pqs0xky`) no code is reachable. A thread
 *   without a unit pin is excluded from the operation by the context-type
 *   rows' `except`, not by a refusal code.
 *   2.2.18 (record `get-dependencies`, `zachowanie`): without the pin of a
 *   brief unit's instance the operation has no unit whose dependencies it
 *   could give, so the values whose cell admits it but which do not work on a
 *   brief unit exclude it with `except`. Operacja nie ma stanu, w którym
 *   odmawia: brak przypięcia zdejmuje narzędzie z tury, zamiast dawać odmowę.
 *   So `errorCodes` stays empty (`kodyBledow: n/d`) — no code carries a
 *   refusal for a missing pin. The summary is the record's `podsumowanie`,
 *   verbatim.
 * All `project` scope, `direct` mediation, rendered in `internal` alone by
 * `implementation-tools` (the pin of a `brief_implementation` node);
 * `cli`, `mcp` and `rest` are `n/a` with the records' reasons, verbatim.
 */
function registerImplementationToolOperations(): void {
  const UNIT_PIN = 'operacja wymaga przypięcia instancji unitu briefu, które ma tylko podwątek węzła przebiegu';
  const COMMANDS = {
    internal: direct(),
    cli: na('zestaw komend przyznaje miejsce montowania narzędzi agenta, a terminal ma własny dostęp do projektu'),
    mcp: na('zestaw komend przyznaje miejsce montowania narzędzi agenta, a zewnętrzny harness ma własny dostęp do projektu'),
    rest: na('zestaw komend przyznaje miejsce montowania narzędzi agenta, a interfejs nie ma takiego miejsca'),
  };
  registerRow({
    name: 'list_commands',
    summary: 'Wylicza komendy projektu z zestawu, który miejsce montowania przyznało narzędziom komend.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {},
    errorCodes: [],
    sideEffects: ['none'],
    idempotent: true,
    channels: COMMANDS,
    renderings: { internal: ['implementation-tools.list_commands'] },
  });
  registerRow({
    name: 'run_command',
    summary: 'Uruchamia jedną komendę projektu z przyznanego zestawu i zwraca jej kod wyjścia oraz wyjście.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {
      id: z.string().describe('Id of a command returned by `list_commands`.'),
      args: z
        .record(z.string(), z.union([z.string(), z.array(z.string())]))
        .optional()
        .describe(
          "Values of the command's declared parameters, by parameter name: a string, or a list of strings for a parameter marked `multiple` (an empty list means no value). Omit a parameter to use its default or to leave an optional one out.",
        ),
    },
    errorCodes: ['COMMAND_NOT_AVAILABLE', 'INVALID_ARGUMENT', 'COMMAND_SHELL_UNAVAILABLE'],
    sideEffects: ['file'],
    contentInput: 'n/a',
    idempotent: false,
    channels: COMMANDS,
    renderings: { internal: ['implementation-tools.run_command'] },
  });
  // 2.2.47 (record `get-command-output`, M68 `nr8w64oi`): the companion read of run_command's
  // retained output, windowed by the M39 text-read core; internal only.
  const COMMAND_OUTPUT_THREAD = 'zachowane wyjście należy do wątku, który uruchomił komendę narzędziem agenta';
  registerRow({
    name: 'get_command_output',
    summary: GET_COMMAND_OUTPUT_SUMMARY,
    scope: 'project',
    mediation: 'direct',
    inputSchema: GET_COMMAND_OUTPUT_INPUT_SCHEMA,
    errorCodes: [...GET_COMMAND_OUTPUT_ERROR_CODES],
    sideEffects: ['none'],
    idempotent: true,
    channels: {
      internal: direct(),
      cli: na(`${COMMAND_OUTPUT_THREAD}, a terminal nie ma wątku`),
      mcp: na(`${COMMAND_OUTPUT_THREAD}, a zewnętrzny harness nie uruchamia komend tym narzędziem`),
      rest: na(`${COMMAND_OUTPUT_THREAD}, a interfejs nie ma takiego wyjścia`),
    },
    renderings: { internal: ['implementation-tools.get_command_output'] },
  });
  registerRow({
    name: 'get_dependencies',
    summary: 'Podaje unity, od których zależy unit briefu przypięty do węzła, z ich statusem i commitem.',
    scope: 'project',
    mediation: 'direct',
    inputSchema: {},
    errorCodes: [],
    sideEffects: ['none'],
    idempotent: true,
    channels: { internal: direct(), cli: na(UNIT_PIN), mcp: na(UNIT_PIN), rest: na(UNIT_PIN) },
    renderings: { internal: ['implementation-tools.get_dependencies'] },
  });
}
