import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { z } from 'zod';
import { toolError, toolFailure } from '../operations/envelope.js';
import type { TagsService } from '../services/tags.js';
import type { ReferencesService } from '../services/references.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import { DomainError } from '../services/tags.js';

import type { EntityType } from '../../shared/entities.js';
import type { EntityStore } from '../services/entity-store.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { DiscoveryError, isDiscoveryError, type DiscoveryCore } from '../discovery/index.js';
import { ProjectAddressingError, type CrossProjectReader, type ReadSubject } from '../workspace/project-addressing.js';
import {
  GET_PAGE_OUTLINE_RETURN,
  GET_SECTIONS_DESCRIPTION,
  REFERENCE_TOOLS_GET_PAGE_DESCRIPTION,
  REFERENCE_TOOLS_GET_PAGE_OUTLINE_LEAD,
  SEARCH_PAGES_DESCRIPTION,
} from './tool-contract-text.js';

/**
 * `reference-tools` — tag CRUD, and the in-process transport over the M39
 * discovery core's read side.
 *
 * Two ownerships in one server, deliberately. Writing a tag is the substance of
 * this module. READING — sections, pages, references, consistency, tags — is
 * the core's, and every read tool here is a thin adapter over it, so the chat
 * agent sees exactly the semantics the CLI and the external `c4s-reader` see.
 * The asymmetry where the built-in agent reached for the filesystem while an
 * external one got operations is gone at the level of the contract.
 *
 * 0.2.3 moved the last read tools across: the section listing took the core's
 * discriminated union, `find_references` its target union and full sweep,
 * `list_tags` its opt-in counts — and `list_pages` / `search_pages` /
 * `get_page` / `get_sections` arrived, which is what makes `Glob` / `Grep` /
 * `Read` replaceable at all.
 *
 * 0.2.59 retired that section listing: `get_page_outline` takes one page key and no
 * union at all, and the path from a phrase to a body is two calls rather than three
 * — a `search_pages` hit already carries an anchor, so nothing needs looking up in
 * between.
 */
export interface ReferenceToolsDeps {
  /** M31: per-project host (was the process singleton). */
  pluginHost: ProjectPluginHost;
  tagsService: TagsService;
  referencesService: ReferencesService;
  /**
   * M39: every read tool on this server is an adapter over the discovery core.
   * Tag CRUD stays the substance of this module; reading does not.
   */
  discovery: DiscoveryCore;
  ws: WsEmitter;
  /** M29: persist an entity file after a tag_entity/untag_entity mutation. */
  entityStore: EntityStore;
  /**
   * 2.1.77 (M19 `wjjr1oc0`, M18 `rxlzqki1`): whether the project has the
   * capability `entities`. `false` ⇒ `find_references` has no rendering here
   * and the tag tools (M18) are absent — the server keeps the page reads and
   * `check_consistency`. Absent ⇒ entities present.
   */
  entities?: boolean;
  /**
   * 2.1.167 (M43 `r7tzdg5b` rule `project-addressing`, M31 `bblc0pf2`): the
   * executor the read tools of this project's turns share. With it the seven
   * reads carry `project` in their declaration as their records state it; a
   * `project` other than the current one runs the read in that project's
   * context, through the admissibility step. 2.2.8 (M77 `n9aokqj2`, brief
   * §5.1): whether a TURN keeps that `project` is decided by presence
   * evaluation of the read's cell toward others, when the turn's servers are
   * assembled (`gateServerByCells`, `operations/profile-gate.ts`): where it is
   * not declared the turn gets the read without it, and a `project` passed
   * anyway is refused. Absent ⇒ no `project` anywhere and every read is the
   * current project's.
   */
  crossProjectReader?: CrossProjectReader;
}

/** 2.1.167 — the `project` parameter of the read tools, as their `mcp-tool` records state it. */
export const PROJECT_PARAM_DESCRIPTION =
  'Id of a workspace project, as list_projects returns it; defaults to the current project. Naming another project reads that project: the response echoes `project`, carries no `hash`, and every follow-up call must pass the same `project`.';

/**
 * 2.1.167 (M39 `7dad4wt0`, `jq37jnta`): `INDEX_STALE` from another project's
 * projection keeps its code; only the message changes — it names the target
 * project and offers no rebuild path, because the projection is the target's
 * and its rebuild is not the caller's.
 */
export function foreignIndexStale(err: DiscoveryError, project: string): DiscoveryError {
  return new DiscoveryError(
    'INDEX_STALE',
    `${err.message} — in project '${project}', whose projection this is`,
    `The projection belongs to project '${project}': its rebuild is not this caller's. Retry later with the same \`project\`, or leave this read.`,
  );
}

/**
 * 2.1.167 — the envelope of a read of another project: no `hash` (it would
 * arm a write the caller cannot make there), `project` echoed where `hash`
 * stood (else behind `results`), and a continuation `message` that carries
 * the same `project` for the follow-up calls.
 */
export function foreignReadEnvelope(payload: unknown, project: string): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const src = payload as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const placeAt = 'hash' in src ? 'hash' : 'results' in src ? 'results' : null;
  for (const [key, value] of Object.entries(src)) {
    if (key === 'hash') {
      out.project = project;
      continue;
    }
    out[key] = value;
    if (key === placeAt) out.project = project;
  }
  if (placeAt === null) out.project = project;
  if (typeof out.message === 'string' && out.message.length > 0) {
    out.message =
      `${out.message} This read is of project '${project}': pass \`project: "${project}"\` to every follow-up call ` +
      '(get_page_outline, get_sections, get_page); its response carries no `hash`, so it arms no write.';
  }
  return out;
}

export function createReferenceToolsServer(deps: ReferenceToolsDeps): CapturedMcpServer {
  const pluginHost = deps.pluginHost;
  const reader = deps.crossProjectReader;
  /**
   * `project` on the seven reads, as their records declare it, whenever the
   * server has a reader. 2.2.8 (M43 `r7tzdg5b`, M77 `n9aokqj2`): a turn keeps
   * it only where presence evaluation of the read's cell toward others passes;
   * the turn's assembly withdraws it elsewhere and refuses a `project` passed
   * anyway (`withoutProjectParam`, `operations/addressing.ts`). Never on
   * `check_consistency` and never on a write.
   */
  const projectShape: { project?: z.ZodOptional<z.ZodString> } = reader
    ? { project: z.string().optional().describe(PROJECT_PARAM_DESCRIPTION) }
    : {};
  /** The input of a read under rule `project-addressing`: its own shape plus `project`. */
  const readSchema = (shape: Record<string, unknown>): Record<string, unknown> => shape;
  /**
   * Runs one page read on the core of the project `project` names: the current
   * project's when absent or equal to it, else the target's own core inside its
   * released context (anchors, roots and pages resolve there). The foreign
   * answer is re-framed by {@link foreignReadEnvelope}; its `INDEX_STALE` by
   * {@link foreignIndexStale}. `section_ref` in a body stays raw — the core
   * never expands it. `call` gets the target's id as `foreignProject` on a
   * foreign read, so a core that shapes a continuation (`get_page`) can put
   * `project` into the calls it proposes and leave out the write.
   *
   * 2.2.8 (M31 `bblc0pf2`): `subject` is the read's cell toward the target —
   * `pages:read` for the page reads, `entities:read` for `list_tags` and
   * `find_references`, which need the target's entities. A read the access
   * evaluation refuses answers `ACCESS_DENIED` with its details.
   */
  const readPages = async (
    project: unknown,
    call: (core: DiscoveryCore, foreignProject?: string) => Promise<unknown> | unknown,
    subject: ReadSubject = 'pages',
  ): Promise<unknown> => {
    const named = project === undefined || project === null ? undefined : String(project);
    if (!reader || named === undefined) return call(deps.discovery);
    return reader.read(named, subject, async (target) => {
      if (!target.foreign) return call(deps.discovery);
      const core = target.context.specProjectReads?.current?.discovery;
      if (!core) throw new Error(`project '${target.projectId}' exposes no page read core`);
      try {
        return foreignReadEnvelope(await call(core, target.projectId), target.projectId);
      } catch (err) {
        if (isDiscoveryError(err) && err.code === 'INDEX_STALE') throw foreignIndexStale(err, target.projectId);
        throw err;
      }
    });
  };
  const ok = (payload: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  });
  const fail = (err: unknown) => {
    /**
     * A core error already carries its code, its message AND its navigation —
     * every `*_NOT_FOUND` lists alternatives, every `INVALID_ARGUMENT` states
     * the call that would have worked. Collapsing it to `INTERNAL` here would
     * throw away the half that tells the agent what to do next, which is the
     * whole point of the core's error catalogue.
     */
    // The shared envelope. `toolFailure` reads `code`/`hint` structurally, so a
    // discovery error and a domain error come out the same shape — which is what
    // the branch below used to spell twice, differently.
    // 2.1.167 (M31 `bblc0pf2`): a refusal of the project-addressing path keeps
    // its remedy (e.g. `state`, the release's refusal state) — as
    // `entity-tools` answers it.
    if (err instanceof ProjectAddressingError) {
      return toolError(err.code, err.message, err.hint, err.extra ? { ...err.extra } : undefined);
    }
    return toolFailure(err);
  };

  // entityType is open-ended now — runtime validation against the host's
  // available manifests, not a literal-union schema. Keeps the tool schema
  // stable when plugins are added/removed.
  const entityTypeSchema = z.string();

  const validateActiveType = (type: string): EntityType => {
    if (!pluginHost.getEntity(type)) {
      const known = pluginHost.listAvailable().map((m) => m.type);
      throw new DomainError(
        'VALIDATION',
        `unsupported or inactive entity type '${type}'. Active: [${known.join(', ')}]`,
      );
    }
    // Cast: EntityType is a literal union pinned to the four core plugins.
    // Runtime validation is via pluginHost.getEntity(); the narrowing exists
    // only to satisfy TagsService / ReferencesService signatures until
    // EntityType is relaxed to `string` (Phase 4 follow-up).
    return type as EntityType;
  };

  const createTag = mcpTool(
    'create_tag',
    [
      'Create a new tag for classifying entities. Returns { slug, name } — the slug is DERIVED from `name`, not supplied.',
      'You rarely need this: `tag_entity` creates any tag it does not find, so call this one only to register a tag up front, or to give it a `description` — the one field carrying what the tag MEANS, and the only thing that keeps a taxonomy legible to the next author.',
    ].join('\n'),
    {
      name: z.string().describe('Display name'),
      color: z.string().optional().describe('Hex color (e.g. #4A90D9)'),
      description: z.string().optional(),
    },
    async (args) => {
      try {
        const tag = deps.tagsService.create({
          name: String(args.name),
          color: args.color as string | undefined,
          description: args.description as string | undefined,
        });
        deps.ws.broadcast({ kind: 'tag:changed', slug: tag.slug, action: 'create' });
        return ok({ slug: tag.slug, name: tag.name });
      } catch (err) {
        return fail(err);
      }
    },
  );

  const updateTag = mcpTool(
    'update_tag',
    'Update tag properties (name, color, description). If name changes, slug is regenerated and references in pages are updated.',
    {
      slug: z.string(),
      data: z.object({
        name: z.string().optional(),
        color: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
      }),
    },
    async (args) => {
      try {
        const data = args.data as Record<string, unknown>;
        // A slug rename is one multi-file operation over pages, tags.json and
        // the entity files (M18 `91vuvf2u`, M42 `gg7sxih6`).
        const tag = await deps.referencesService.updateTag(deps.tagsService, String(args.slug), {
          name: data.name as string | undefined,
          color: data.color as string | null | undefined,
          description: data.description as string | null | undefined,
        });
        deps.ws.broadcast({ kind: 'tag:changed', slug: tag.slug, action: 'update' });
        return ok({ slug: tag.slug, updated: true });
      } catch (err) {
        return fail(err);
      }
    },
  );

  const deleteTag = mcpTool(
    'delete_tag',
    'Delete a tag. Removes all entity-tag assignments (CASCADE).',
    { slug: z.string() },
    async (args) => {
      try {
        const result = deps.tagsService.remove(String(args.slug));
        deps.ws.broadcast({ kind: 'tag:changed', slug: String(args.slug), action: 'delete' });
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  const listTags = mcpTool(
    'list_tags',
    'List the project tags, paginated. `withCounts` is OFF by default because full per-type counts are a cartesian product of tags by active types — ask for them when you need them, or use `minCount` to keep only tags used at least N times. `coOccurringWith` takes a tag slug and returns the tags sharing entities with it, with multiplicity: the way to discover a taxonomy without already knowing it. Returns { items, total, hasMore }.',
    readSchema({
      withCounts: z.boolean().optional().describe('Include per-type usage counts; default false'),
      minCount: z.number().int().nonnegative().optional().describe('Only tags used at least this many times'),
      coOccurringWith: z.string().optional().describe('Tag slug — return the tags sharing entities with it'),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
      ...projectShape,
    }),
    async (args) => {
      try {
        // With a foreign `project` the tags are counted in the TARGET.
        return ok(
          await readPages(
            args.project,
            (core) =>
              core.listTags({
                withCounts: args.withCounts === true,
                minCount: args.minCount as number | undefined,
                coOccurringWith: args.coOccurringWith as string | undefined,
                limit: args.limit as number | undefined,
                offset: args.offset as number | undefined,
              }),
            'entities',
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  const tagEntity = mcpTool(
    'tag_entity',
    'Add tags to an entity. Idempotent — already assigned tags are skipped. Creates tags if they do not exist. Replaces the entity tag set with the union of existing + new.',
    {
      type: entityTypeSchema,
      slug: z.string(),
      tags: z.array(z.string()),
    },
    async (args) => {
      try {
        const type = validateActiveType(String(args.type));
        const slug = String(args.slug);
        const newTags = args.tags as string[];
        if (!pluginHost.entityExists(type, slug)) throw new DomainError('NOT_FOUND', `${type} '${slug}' not found`);
        const existing = deps.tagsService.getEntityTagSlugs(type, slug);
        const union = [...new Set([...existing, ...newTags])];
        // `assignTags` takes NAMES and returns the SLUGS it materialized them
        // to. Broadcasting the input instead would announce `Auth Layer` for a
        // tag whose slug is `auth-layer` — a key no listener can match — and
        // would re-announce an already-assigned tag on every call, because
        // `existing` holds slugs and the comparison would be name-vs-slug.
        const assigned = deps.tagsService.assignTags(type, slug, union);
        deps.entityStore.persist(type, slug);
        deps.ws.broadcast({ kind: 'entity:changed', entityType: type, slug, action: 'update' });
        // M49: an assignment changes the tag's membership too — the tag views
        // (counts, co-occurrence) listen on `tag:changed`, not on the entity.
        const added = assigned.filter((s) => !existing.includes(s));
        for (const tag of added) {
          deps.ws.broadcast({ kind: 'tag:changed', slug: tag, action: 'update' });
        }
        return ok({ tagged: true, addedCount: added.length });
      } catch (err) {
        return fail(err);
      }
    },
  );

  const untagEntity = mcpTool(
    'untag_entity',
    'Remove tags from an entity.',
    {
      type: entityTypeSchema,
      slug: z.string(),
      tags: z.array(z.string()),
    },
    async (args) => {
      try {
        const type = validateActiveType(String(args.type));
        const slug = String(args.slug);
        const toRemove = new Set(args.tags as string[]);
        if (!pluginHost.entityExists(type, slug)) throw new DomainError('NOT_FOUND', `${type} '${slug}' not found`);
        const existing = deps.tagsService.getEntityTagSlugs(type, slug);
        const remaining = existing.filter((s) => !toRemove.has(s));
        deps.tagsService.assignTags(type, slug, remaining);
        deps.entityStore.persist(type, slug);
        deps.ws.broadcast({ kind: 'entity:changed', entityType: type, slug, action: 'update' });
        for (const tag of existing.filter((t) => toRemove.has(t))) {
          deps.ws.broadcast({ kind: 'tag:changed', slug: tag, action: 'update' });
        }
        return ok({ untagged: true, removedCount: existing.length - remaining.length });
      } catch (err) {
        return fail(err);
      }
    },
  );

  const findReferences = mcpTool(
    'find_references',
    'Who points at this? Three targets: { target: "entity", type, slug } — which pages embed it, and with `includeTagMatches` also the <tagged_list/> / <tagged_list_mixed/> pages whose `tags` intersect the entity\'s (those rows carry `via: string[]`); { target: "section", anchor } — who cites this section; { target: "page", rootId, path } — who links this page, full key required. Calling without `target` returns INVALID_ARGUMENT listing the variants. A target with no references is a SUCCESS with an empty list and total: 0. Rows carry `rootId`, and the sweep covers every reference-validated root. Each row is `{ rootId, pagePath, anchor?, tagType, line, raw?, via? }` with mandatory `total` and `hasMore`; in a root without section anchors (its kind does not inject them) a row has no `anchor` — it is addressed by `rootId`, `pagePath` and `line`. Scope is document edges — entity-to-entity links specific to a type (ac.verifies, foreign keys) are entity data, and check_consistency rule 9 reports their integrity. Use it to see where something is used before modifying or deleting it.',
    readSchema({
      target: z.enum(['entity', 'section', 'page']).optional().describe('Identity regime of the target; required'),
      type: entityTypeSchema.optional().describe('With target:"entity" — entity type'),
      slug: z.string().optional().describe('With target:"entity" — entity slug'),
      anchor: z.string().optional().describe('With target:"section" — section anchor'),
      rootId: z.string().optional().describe('With target:"page" — which page root'),
      path: z.string().optional().describe('With target:"page" — page path relative to the root'),
      includeTagMatches: z.boolean().optional(),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
      ...projectShape,
    }),
    async (args) => {
      try {
        // M39: the sweep is the core's. This tool used to call the M19 core
        // directly over ONE page source — the one `PagesService` it happened to
        // hold — so a reference from any other root was invisible to it.
        // 2.1.167: with a foreign `project` the root, the type and the swept
        // roots resolve in the TARGET project.
        return ok(
          await readPages(
            args.project,
            (core) =>
              core.findReferences({
                target: args.target,
                type: args.type === undefined ? undefined : String(args.type),
                slug: args.slug === undefined ? undefined : String(args.slug),
                anchor: args.anchor === undefined ? undefined : String(args.anchor),
                rootId: args.rootId === undefined ? undefined : String(args.rootId),
                path: args.path === undefined ? undefined : String(args.path),
                includeTagMatches: args.includeTagMatches === true,
                limit: args.limit as number | undefined,
                offset: args.offset as number | undefined,
              } as Parameters<DiscoveryCore['findReferences']>[0]),
            'entities',
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  // ASSUMPTION:dev-0020 — 2.1.118 (rule 17): the description follows the record
  // (17 rules, `rejectedPayloads`), keeping the rule-16 wording the code already
  // carried (a block may also end with its list item or block quote).
  const checkConsistency = mcpTool(
    'check_consistency',
    'Run a full consistency check across pages, entities, and tags — 17 rules. `brokenReferences` collects rules 1, 5, 6 and 12 in ONE list, each row carrying `reason`: "missing" (rule 1 — no such entity), "inactive" (rule 5 — the type\'s plugin is not active), "unknown" (rule 6 — no such type); the type is always resolved from the tag\'s `type` attribute, hidden types like `diagram` included (rule 12). Also: orphaned entity_tag rows (rule 2), unreferenced entities (3), invalid tag references (4), unanchored headings (7 — section-indexed roots; a `## X` inside a code block is not a heading), broken <section_ref/> anchors (8), broken AC verifies (9), entity-without-AC-coverage (10 — config.consistency.requireAcCoverage), module-without-AC (11 — config.consistency.requireModuleAc), duplicate anchors (13 — the row lists EVERY location; a line inside a code block does not count), tags-without-consumer (14 — config.consistency.requireTagConsumer; `entity-{slug}` and `mNN` tags on ACs are exempt), anchor lines in code (15 — `anchorLinesInCode`; informational), code blocks never closed (16 — `unclosedCodeBlocks`: an open fence or multi-line HTML comment nothing closes — it runs to the end of the page, or ends only with the list item or block quote it was opened in; `line` = its opening line; up to that end headings make no sections, and its XML tags are not rewritten on a slug/anchor change, not checked by rules 1 and 3, not returned by find_references and not indexed as todos, while text after the container is read as usual; informational) and payload-upgrade refusals (17 — `rejectedPayloads`; files on disk only; warning). Every row that points at a page carries the page key `rootId` + `pagePath` (rules 11, 15 and 16 included); in a root without section anchors such a row is addressed by `rootId`, `pagePath` and `line`, without an anchor. Optional filters: `severity` ("error" | "warning"), `rule` (1–17 or a name), `limit` (per-bucket cap). The envelope carries `truncated: true` whenever `limit` actually cut a bucket — `summary` always counts the WHOLE project, before any filter.',
    {
      severity: z.enum(['error', 'warning']).optional(),
      rule: z.union([z.string(), z.number()]).optional().describe('Rule number or name, 1 to 17'),
      limit: z.number().int().positive().optional(),
    },
    async (args) => {
      try {
        // M39: the rules live in the discovery core, which sweeps every
        // reference-validated root. This server used to own them and could only
        // ever see the one page root it happened to hold.
        return ok(
          await deps.discovery.checkConsistency({
            severity: args.severity as 'error' | 'warning' | undefined,
            rule: args.rule as string | number | undefined,
            limit: args.limit as number | undefined,
          }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  const getPageOutline = mcpTool(
    'get_page_outline',
    REFERENCE_TOOLS_GET_PAGE_OUTLINE_LEAD + GET_PAGE_OUTLINE_RETURN,
    readSchema({
      rootId: z.string().describe('Which page root. Required — the same relative path can exist in several roots.'),
      path: z.string().describe('Page path relative to the root.'),
      ...projectShape,
    }),
    async (args) => {
      try {
        return ok(
          await readPages(args.project, (core) =>
            core.getPageOutline({ rootId: String(args.rootId), path: String(args.path) }),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  /**
   * 0.2.3 item 14, stage one: operational parity.
   *
   * Reading the specification used to be something this agent did with `Glob`,
   * `Grep` and `Read` — an undocumented fourth transport with no pagination, no
   * measurement, and no notion of a page root, which is why `Glob **\/*.md`
   * could see briefs, patches and the entity catalogue. These four tools are
   * the domain replacement: they address pages as `(rootId, relPath)` over
   * `config.roots[]`, so there is no value of any parameter that names those
   * directories. The barrier is the absence of an address, not a rule in a
   * prompt.
   *
   * Stage one is parity ONLY. The built-ins stay available and the prompt does
   * not yet prefer these; that call belongs to the next release and to turn
   * telemetry, not to this diff.
   */
  const listPages = mcpTool(
    'list_pages',
    'List the pages of one root, paginated, each with a title, section count, byte size and mtime — the domain replacement for globbing the specification. `rootId` is required because the same relative path can exist in several roots; `sort` is an explicit parameter ("path" by default and deterministic, or "modified"). The root list holds page roots only, so no call here can name a brief, a patch or the entity catalogue.',
    readSchema({
      rootId: z.string().describe('Which page root'),
      prefix: z.string().optional().describe('Restrict to paths starting with this prefix'),
      sort: z.enum(['path', 'modified']).optional().describe('Order; default "path"'),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
      ...projectShape,
    }),
    async (args) => {
      try {
        // With a foreign `project` the roots resolve in the TARGET project.
        return ok(
          await readPages(args.project, (core) =>
            core.listPages({
              rootId: String(args.rootId),
              prefix: args.prefix === undefined ? undefined : String(args.prefix),
              sort: args.sort as 'path' | 'modified' | undefined,
              limit: args.limit as number | undefined,
              offset: args.offset as number | undefined,
            }),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  const searchPages = mcpTool(
    'search_pages',
    SEARCH_PAGES_DESCRIPTION,
    readSchema({
      query: z.string().optional().describe('Phrase to look for; case-insensitive substring, matches inside words too. A UI-grade instrument — prefer `regex` for precision.'),
      regex: z.string().optional().describe('Regular expression; the DEFAULT instrument here, not a fallback. Matched per line, case-insensitively.'),
      rootId: z.string().optional().describe('Valve 1 — restrict to one root; omit to search all of them'),
      mode: z
        .enum(['count', 'map', 'hits'])
        .optional()
        .describe('Shape of the answer; default "map". Pass "hits" explicitly when you need the prose.'),
      pathInclude: z.string().optional().describe('Valve 2 — regex over the page path; non-matching pages are rejected before being opened'),
      pathExclude: z.string().optional().describe('Valve 2 — regex over the page path; matching pages are rejected before being opened'),
      anchors: z.array(z.string()).optional().describe('Valve 3, sharpest — limit the scan to these sections'),
      context: z.number().int().nonnegative().optional().describe('Lines of context around each match in "hits" mode. Overlapping windows merge into one block; no line is emitted twice.'),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
      ...projectShape,
    }),
    async (args) => {
      try {
        // With a foreign `project` the roots, anchors and index freshness are the TARGET's.
        return ok(
          await readPages(args.project, (core) =>
            core.searchPages({
              query: args.query === undefined ? undefined : String(args.query),
              regex: args.regex === undefined ? undefined : String(args.regex),
              rootId: args.rootId === undefined ? undefined : String(args.rootId),
              mode: args.mode as 'count' | 'map' | 'hits' | undefined,
              pathInclude: args.pathInclude === undefined ? undefined : String(args.pathInclude),
              pathExclude: args.pathExclude === undefined ? undefined : String(args.pathExclude),
              anchors: args.anchors as string[] | undefined,
              context: args.context as number | undefined,
              limit: args.limit as number | undefined,
              offset: args.offset as number | undefined,
            }),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  const getSections = mcpTool(
    'get_sections',
    GET_SECTIONS_DESCRIPTION,
    readSchema({
      anchors: z
        .array(z.string())
        .describe('Section anchors (6-12 lowercase alphanumerics each), in order'),
      includeSubtree: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          'Also return every section beneath each anchor as its OWN item, in document order behind it. Widens the set of items, never an item\'s body — a parent carries only its own body either way.',
        ),
      ...projectShape,
    }),
    async (args) => {
      try {
        // With a foreign `project` the anchors resolve in the TARGET's index,
        // even where the current project has the same anchor.
        return ok(
          await readPages(args.project, (core) =>
            core.getSections({
              anchors: (args.anchors as string[]).map(String),
              includeSubtree: args.includeSubtree === true,
            }),
          ),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  const getPage = mcpTool(
    'get_page',
    REFERENCE_TOOLS_GET_PAGE_DESCRIPTION,
    // A LOOSE object, not a bare shape: the SDK strips unknown keys from a bare
    // shape, so a stale `range` would vanish before the core could refuse it.
    z
      .object({
        rootId: z.string().optional().describe('Which page root — required'),
        path: z.string().optional().describe('Page path relative to the root'),
        ...projectShape,
      })
      .loose() as unknown as Record<string, unknown>, // the SDK takes a ZodObject; the adapters type says raw shape
    async (args) => {
      try {
        // `project` is the addressing, never forwarded to the core; `range` is.
        return ok(
          await readPages(args.project, (core, foreignProject) => {
            const input = {
              rootId: args.rootId === undefined ? undefined : String(args.rootId),
              path: args.path === undefined ? undefined : String(args.path),
              ...(args.range !== undefined ? { range: args.range } : {}),
            } as Parameters<DiscoveryCore['getPage']>[0];
            // the continuation of a foreign read names its `project` and arms no write
            return foreignProject === undefined ? core.getPage(input) : core.getPage(input, { foreignProject });
          }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  return createMcpServer({
    name: 'reference-tools',
    tools: [
      ...(deps.entities === false
        ? []
        : [createTag, updateTag, deleteTag, listTags, tagEntity, untagEntity, findReferences]),
      checkConsistency,
      getPageOutline,
      listPages,
      searchPages,
      getSections,
      getPage,
    ],
  });
}
