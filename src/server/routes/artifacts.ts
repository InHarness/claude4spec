import { Router } from 'express';
import type { BriefReadPayload, BriefService } from '../services/brief.js';
import type { PatchReadPayload, PatchService } from '../services/patch.js';
import type { PlanReadPayload, PlanService } from '../services/plan.js';
import type { FileVersionService, FileVersionListItem, FileVersionDetail } from '../services/file-version.js';
import type { ChatService } from '../services/chat.js';
import { chatArtifact, artifactRootId, type ArtifactKind } from '../services/chat-artifacts.js';
import {
  companionOwnerOf,
  derivedPredecessor,
  executionStateFieldOf,
  fieldDomainValues,
  fieldInDomain,
  headerContractOf,
  headerFieldContract,
  requiredCompanion,
  resolveFieldValue,
  withResolvedExecutionState,
  type HeaderContract,
  type HeaderFieldValue,
  type PatchState,
} from '../../shared/root-kinds.js';
import { pinArtifactThread } from '../services/artifact-pin.js';
import type {
  ArtifactFrontmatterUpdateRequest,
  ArtifactListItem,
  ArtifactResponse,
  ArtifactWriteResponse,
  ArtifactThreadListItem,
  ArtifactThreadCreateRequest,
} from '../../shared/entities.js';
import { DomainError } from '../services/tags.js';
import type { ArtifactReadArgs, ArtifactReadWindowArg } from '../services/artifact-read.js';

/**
 * 2.1.48 (M36 `r2nekhf5`) — what the detail route asks a kind's service for.
 * The editor projection is `{ full: true }`; the operation projection is the
 * `get_<kind>` read in the `rest` channel: the artifact read contract's
 * arguments (2.2.10, M36 `9ughe5kw` — `range`, `stat`, `query` / `regex`,
 * `limit` / `offset`, `hash`), parsed from the query, plus the channel whose
 * spelling the hints use. Passed to the services as is.
 */
type ArtifactDetailRead =
  | { full: true }
  | { args: ArtifactReadArgs; channel: 'rest' };

/**
 * M36 — generic REST family replacing the per-kind `/api/briefs/*`/`/api/patches/*`
 * routes (7 endpoints, parametrized by `:kind`). `BriefService`/`PatchService`/
 * `PlanService` stay the kind-specific implementations (each has its own
 * creation flow / query-filter semantics that don't generalize cleanly) — this
 * router is a thin adapter layer translating each service's internal shape to
 * the generic `ArtifactResponse`/`ArtifactListItem` DTOs at the REST boundary.
 *
 * `plan`'s generic `/api/artifacts/plan/*` endpoints (list/detail/versions/
 * content/frontmatter) replace the pre-0.1.127 bespoke `GET /api/plans`,
 * `GET/PUT/PATCH /api/plans/:planId` routes; `plan`'s slice routes
 * (`create-thread`, `last-thread`, `by-thread`) stay in `routes/plans.ts`.
 *
 * 2.2.8 (M36 `m36bind01`, brief §6): ONE pin mode for every subject with
 * `artifact: yes`. `POST /:kind/<path>/threads` founds a new thread with the
 * subject's `chat_thread` column set ({@link pinArtifactThread}); the adapter
 * only proves the file exists and names the auto-title ({@link ArtifactKindAdapter.pinTitle}).
 *
 * 0.1.139: `GET /:kind/<path>/threads` joined the family as its 8th endpoint,
 * and thread *listing* left the adapter entirely — every kind resolves through
 * its subject's `chat_thread` column (`chatArtifact(kind).threadColumn`) to the single
 * `ChatService.listThreadsByArtifact` query, so there is nothing per-kind left
 * to dispatch on. `GET /api/plans/:slug/threads` was retired with it.
 */
/**
 * 2.1.167 (M36 `9p8nltkf`) — what a kind's list answers: its rows and, for a
 * kind whose list declares it (plan), `total` — the count after the filters and
 * before the window — answered next to `data`.
 */
interface ArtifactListResult {
  rows: ArtifactListItem[];
  total?: number;
}

interface ArtifactKindAdapter {
  /**
   * Called only with a query {@link assertDeclaredListQuery} admitted for the
   * kind. `executionState` is the parsed value of the execution-state filter
   * (the parameter named after the kind's execution-state field, a value of its
   * domain; {@link parseExecutionStateFilter}), compared with the RESOLVED
   * state; `undefined` = no filter. The route resolves the rows' `frontmatter`
   * afterwards ({@link withResolvedExecutionState}).
   */
  list(query: Record<string, unknown>, executionState: HeaderFieldValue | undefined): ArtifactListResult;
  /**
   * The detail route's read — see {@link parseDetailProjection} for the two
   * projections. 2.2.10: a kind on the artifact read contract (brief) answers
   * the operation projection with the contract's payload of its `get_<kind>`.
   */
  get(
    path: string,
    read: ArtifactDetailRead,
  ): Promise<ArtifactResponse | BriefReadPayload | PatchReadPayload | PlanReadPayload>;
  updateContent(path: string, content: string, expectedHash: string): Promise<ArtifactWriteResponse>;
  /**
   * The header write of a kind without {@link writeHeader} (plan, brief), which
   * merges under its own per-path lock. 2.2.47: patch has none — its only
   * header write is `writeHeader`.
   */
  updateFrontmatter?(path: string, frontmatter: Record<string, unknown>): Promise<ArtifactWriteResponse>;
  /**
   * 2.2.47 (M36 `0wsf113n`) — a kind whose service runs the whole header write
   * in its per-path critical section (patch: `PatchService.writeHeader` in its
   * `KeyedQueue`): `prepare` gets the header read under the lock and returns the
   * header to write (validation, derived predecessor, companion removal). The
   * route prefers it over {@link updateFrontmatter}; a kind without it (plan,
   * brief) keeps its own per-path locking for the merge.
   */
  writeHeader?(
    path: string,
    prepare: (fileHeader: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<ArtifactWriteResponse>;
  /**
   * 2.2.8 (M36 `m36bind01`) — the pin's only per-kind part: the artifact file
   * must exist (the kind's not-found refusal, a 404, before any row is
   * inserted), and its auto-title for a thread opened without a `name`.
   */
  pinTitle(path: string): Promise<string>;
  /**
   * 2.1.13 — a kind whose catalog rows give its version renderings their own
   * codes (plan: `list_plan_versions` / `get_plan_version`, PLAN_NOT_FOUND +
   * INVALID_ARGUMENT) answers them itself; a kind without these falls back to
   * the generic `file_version` reads below (NOT_FOUND-free list,
   * VERSION_NOT_FOUND / VALIDATION on a single version).
   */
  listVersions?(path: string): Promise<FileVersionListItem[]>;
  getVersion?(path: string, rawVersion: string): Promise<FileVersionDetail>;
}

export interface ArtifactsRouterDeps {
  /**
   * 2.1.121 (M36 `ff7ootuy`): each kind is registered only in a project with the
   * subject with `artifact: yes` (`artifactKindsInProject`) — `brief` with
   * `briefs`, `patch` with `patches`, `plan` with `plans`. Absent, every route
   * of the family answers `404 UNKNOWN_ARTIFACT_KIND` for the kind.
   */
  brief?: BriefService;
  patch?: PatchService;
  plan?: PlanService;
  pageVersions: FileVersionService;
  chat: ChatService;
  /**
   * 2.2.8 (M36 `m36bind01`) — the values of this project's context-type
   * registry (`contextTypesFor(capabilities)`); a pin founds its thread with the
   * row these cells select ({@link pinRowOf}). Absent (rigs) = every row.
   */
  contextTypes?: readonly string[];
}

/**
 * 2.2.8 (M36 `m36bind01`, brief §6) — the one pin mode lives in
 * `services/artifact-pin.ts`, shared with `POST /api/briefs` and the plan's
 * `create-thread`; re-exported here for the route's existing importers.
 */
export { pinArtifactThread };


/**
 * 2.1.167 (M36 `9p8nltkf`, endpoint `GET /api/artifacts/:kind`) — the query
 * parameters each kind's list declares besides its execution-state filter. The
 * family carries the mechanism; the VALUES are the owning modules' (brief: M21,
 * patch: M23, plan: M10):
 *   - brief: the `limit` / `offset` window of `list_briefs`;
 *   - patch: `?release=` (2.1.121, replacing `?brief=`);
 *   - plan: `?search=` (title or path), `?order=` and the window.
 * 2.2.47 (brief §1.3): the execution-state filter is not listed here — its
 * parameter is named after the field the kind's header contract marks as the
 * execution state ({@link listQueryDeclarationsOf}): `?implemented=` (brief),
 * `?applied=` (plan), `?state=` (patch). A parameter given for a kind that does
 * not declare it — `?applied=` on patch included — is a 400, never a silently
 * ignored filter, which would answer with the very list the caller was trying
 * to narrow.
 */
const LIST_QUERY_DECLARATIONS: Record<ArtifactKind, readonly string[]> = {
  brief: ['limit', 'offset'],
  patch: ['release'],
  plan: ['search', 'order', 'limit', 'offset'],
};

/** The header contract of a kind's root kind — the source of its mutable fields and execution state. */
function artifactHeaderContract(kind: ArtifactKind): HeaderContract {
  const rootKind = chatArtifact(kind).rootKind;
  const contract = headerContractOf(rootKind);
  if (!contract) throw new Error(`root kind '${rootKind}' declares no header contract`);
  return contract;
}

/** Every list parameter of a kind: its execution-state field's name first, then {@link LIST_QUERY_DECLARATIONS}. */
function listQueryDeclarationsOf(kind: ArtifactKind): string[] {
  const stateField = executionStateFieldOf(artifactHeaderContract(kind));
  return [...(stateField ? [stateField] : []), ...(LIST_QUERY_DECLARATIONS[kind] ?? [])];
}

/**
 * 2.2.47 (brief §1.3, endpoint `GET /api/artifacts/:kind`) — the execution-state
 * filter: the query parameter named after the contract's execution-state field,
 * its values that field's domain (`true` / `false` for a boolean domain, spelled
 * as such in the query). Omitted means "all"; per L4's Optional filters
 * convention there is no `all` literal — any value outside the domain is a 400.
 */
function parseExecutionStateFilter(
  contract: HeaderContract,
  query: Record<string, unknown>,
): HeaderFieldValue | undefined {
  const field = executionStateFieldOf(contract);
  if (field === undefined) return undefined;
  const raw = query[field];
  if (raw === undefined) return undefined;
  const values = fieldDomainValues(contract, field) ?? [];
  const match = values.find((v) => String(v) === raw);
  if (match === undefined) {
    throw new DomainError(
      'VALIDATION',
      `?${field} must be one of ${values.map((v) => `'${String(v)}'`).join(', ')} (omit for all), got ${JSON.stringify(raw)}`,
    );
  }
  return match;
}

/** The plan list's two orders (M10): `created` is the default, `updated` the other. */
const PLAN_LIST_ORDERS = ['created', 'updated'] as const;
type PlanListOrder = (typeof PLAN_LIST_ORDERS)[number];

/**
 * Rejects, with the route's existing validation code (`VALIDATION`), every query
 * parameter the kind's list does not declare, and a declared one given more than
 * once (Express hands it over as an array, which no filter of the family reads).
 */
function assertDeclaredListQuery(kind: ArtifactKind, query: Record<string, unknown>): void {
  const declared = listQueryDeclarationsOf(kind);
  const undeclared = Object.keys(query).filter((k) => !declared.includes(k));
  if (undeclared.length > 0) {
    throw new DomainError(
      'VALIDATION',
      `the ${kind} list does not declare ${undeclared.map((k) => `?${k}`).join(', ')}` +
        (declared.length > 0 ? ` (declared: ${declared.map((k) => `?${k}`).join(', ')})` : ' (it declares no parameters)'),
    );
  }
  for (const name of declared) {
    const value = query[name];
    if (value !== undefined && typeof value !== 'string') {
      throw new DomainError('VALIDATION', `?${name} must be given once, as a single value`);
    }
  }
}

/**
 * `?order=created|updated` — the plan list's order (2.1.167, M10). Omitted means
 * the default `created`; any other value — the literal `all` and the empty one
 * included — is outside the declaration and a 400.
 */
function parsePlanOrder(raw: unknown): PlanListOrder {
  if (raw === undefined) return 'created';
  if (typeof raw === 'string' && (PLAN_LIST_ORDERS as readonly string[]).includes(raw)) return raw as PlanListOrder;
  throw new DomainError(
    'VALIDATION',
    `?order must be one of ${PLAN_LIST_ORDERS.map((o) => `'${o}'`).join(', ')} (omit for 'created'), got ${JSON.stringify(raw)}`,
  );
}

/**
 * 2.2.47 (M36 `m36l4fam`, `7kzxldee`) — the generic frontmatter guard, read
 * only from the root kind's header contract; it names no field of any kind.
 *
 * Step 1, {@link assertFrontmatterKeysAndValues}, needs no file: a key outside
 * the contract's mutable fields — a predecessor included, since a predecessor is
 * never mutable — is `IMMUTABLE_FIELD` with every blocked key named; a value
 * outside its field's domain is `INVALID_FIELD_VALUE` naming field and value. A
 * mutable field without a domain accepts any value.
 *
 * Step 2, {@link assertFrontmatterCompanions}, runs on the MERGED state: the
 * file header with every domain field resolved first (its predecessor
 * included, {@link resolveFieldValue}), the sent keys over it. For each field
 * declaring a companion, when the write touches the field or its companion:
 * a merged value requiring the companion with the companion missing, or empty
 * after `trim`, is `INVALID_FIELD_VALUE`; a companion sent while the merged
 * value does not require it is `INVALID_FIELD_VALUE` too. So sending the
 * companion alone passes when the file already carries the requiring value.
 */
export function assertFrontmatterKeysAndValues(contract: HeaderContract, sent: Record<string, unknown>): void {
  const mutable = new Set(contract.mutable);
  const blocked = Object.keys(sent).filter((k) => !mutable.has(k));
  if (blocked.length > 0) {
    throw new DomainError(
      'IMMUTABLE_FIELD',
      `cannot mutate immutable frontmatter keys: ${blocked.join(', ')} (mutable: ${[...mutable].join(', ')})`,
    );
  }
  for (const [field, value] of Object.entries(sent)) {
    if (!fieldInDomain(contract, field, value)) {
      const domain = headerFieldContract(contract, field)?.domain;
      const allowed = domain === 'boolean' ? 'true, false' : (domain ?? []).map((v) => JSON.stringify(v)).join(', ');
      throw new DomainError(
        'INVALID_FIELD_VALUE',
        `invalid value for frontmatter field '${field}': ${JSON.stringify(value)} (allowed: ${allowed})`,
      );
    }
  }
}

/** Does the write touch a field with a companion, or a companion? Only then does step 2 need the file header. */
export function frontmatterWriteNeedsCompanionCheck(contract: HeaderContract, sent: Record<string, unknown>): boolean {
  return Object.keys(sent).some(
    (k) => headerFieldContract(contract, k)?.companion !== undefined || companionOwnerOf(contract, k) !== undefined,
  );
}

export function assertFrontmatterCompanions(
  contract: HeaderContract,
  sent: Record<string, unknown>,
  fileHeader: Readonly<Record<string, unknown>>,
): void {
  const has = (o: Readonly<Record<string, unknown>>, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  const fields = contract.fields ?? {};
  // The file header with each domain field resolved (predecessor first), the sent keys over it.
  const resolved: Record<string, unknown> = { ...fileHeader };
  for (const name of Object.keys(fields)) {
    if (fields[name]!.domain !== undefined) resolved[name] = resolveFieldValue(contract, name, fileHeader);
  }
  const merged: Record<string, unknown> = { ...resolved, ...sent };
  for (const name of Object.keys(fields)) {
    const companion = fields[name]!.companion;
    if (!companion) continue;
    if (!has(sent, name) && !has(sent, companion.field)) continue;
    const value = merged[name];
    if (requiredCompanion(contract, name, value) !== undefined) {
      const c = merged[companion.field];
      if (typeof c !== 'string' || c.trim() === '') {
        throw new DomainError(
          'INVALID_FIELD_VALUE',
          `frontmatter field '${name}': ${JSON.stringify(value)} requires a non-empty '${companion.field}'` +
            (has(sent, companion.field) ? `, got ${JSON.stringify(sent[companion.field])}` : ''),
        );
      }
    } else if (has(sent, companion.field)) {
      throw new DomainError(
        'INVALID_FIELD_VALUE',
        `invalid value for frontmatter field '${companion.field}': ${JSON.stringify(sent[companion.field])} ` +
          `is allowed only when '${name}' is ${JSON.stringify(companion.at)} (it is ${JSON.stringify(value)})`,
      );
    }
  }
}

/**
 * 2.2.47 (M36 `7kzxldee` „Zapis pochodnych”) — the header an accepted write
 * leaves in the file: the sent keys merged over the file header; for each sent
 * field with a predecessor, the predecessor derived through the reverse
 * mapping; for each sent field with a companion, the companion removed when
 * the value does not require it. Read from the contract alone — no field names.
 */
export function mergeFrontmatterWrite(
  contract: HeaderContract,
  sent: Record<string, unknown>,
  fileHeader: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...fileHeader, ...sent };
  for (const [field, value] of Object.entries(sent)) {
    const decl = headerFieldContract(contract, field);
    if (!decl || decl.domain === undefined || !fieldInDomain(contract, field, value)) continue;
    const pred = derivedPredecessor(contract, field, value as HeaderFieldValue);
    if (pred) next[pred.field] = pred.value;
    if (decl.companion && requiredCompanion(contract, field, value) === undefined) {
      delete next[decl.companion.field];
    }
  }
  return next;
}

function buildBriefAdapter(deps: ArtifactsRouterDeps & { brief: BriefService }): ArtifactKindAdapter {
  const { brief: briefs } = deps;
  return {
    list(query, executionState) {
      // `implemented` is boolean, default false, without a predecessor: the
      // service's `implemented === true` comparison IS the resolved value.
      const implemented = executionState === undefined ? undefined : executionState === true;
      // Maps listBriefs()'s already-fetched frontmatter/hash directly — no
      // second frontmatter-indexer lookup or file_version query per row.
      // The ORDER is the owning module's (M21, release axis); this endpoint
      // declares none of its own, so it must never re-sort.
      const rows = briefs.listBriefs({ implemented }).map((item) => ({
        path: item.path,
        frontmatter: item.frontmatter,
        hash: item.hash,
        updatedAt: item.lastModifiedAt,
      }));
      /*
       * 2.1.13 — the `list_briefs` row pages with `limit` / `offset`, the window
       * taken AFTER the `implemented` filter (so a page never comes back short
       * because filtered rows were counted). Applied only when the caller asks:
       * the unpaged list is what the UI and `c4s list-briefs` (which counts
       * `total` over it) have always read.
       */
      if (query.limit === undefined && query.offset === undefined) return { rows };
      const { limit, offset } = parsePaging({
        limit: query.limit ?? String(rows.length),
        offset: query.offset,
      });
      return { rows: rows.slice(offset, offset + limit) };
    },
    async get(path, read) {
      if ('full' in read) {
        // The editor projection: the whole file, as before.
        const b = await briefs.getBrief(path, { full: true });
        return { path: b.path, frontmatter: b.frontmatter, body: b.body, content: b.content, hash: b.hash };
      }
      // 2.2.10 (spec-operation `get-brief`) — the operation projection is the
      // `rest` rendering of `get_brief`: the payload of the artifact read
      // contract (header, one view, `truncated`), with no `body` or `content`.
      return briefs.getBrief(path, { ...read.args, channel: read.channel });
    },
    async updateContent(path, content, expectedHash) {
      await briefs.updateContent({ path, content, expectedHash, changedBy: 'user' });
      const b = await briefs.getBrief(path, { full: true });
      return { path: b.path, frontmatter: b.frontmatter, hash: b.hash };
    },
    async updateFrontmatter(path, frontmatter) {
      const implemented =
        typeof frontmatter.implemented === 'boolean' ? frontmatter.implemented : undefined;
      const b = await briefs.updateFrontmatter({ path, patch: { implemented }, changedBy: 'user' });
      return { path: b.path, frontmatter: b.frontmatter, hash: b.hash };
    },
    /**
     * 2.1.13 — the rest renderings of `list_brief_versions` / `get_brief_version`
     * answer with their rows' codes: an unknown path is `BRIEF_NOT_FOUND` (never
     * an empty list), a version off the history `INVALID_ARGUMENT` stating 1..N
     * (ASSUMPTION:dev-0003) — not the generic VERSION_NOT_FOUND / VALIDATION.
     * The list keeps the family's newest-first order.
     */
    async listVersions(path) {
      return briefs.listVersionsAddressed(path);
    },
    async getVersion(path, rawVersion) {
      return briefs.getVersionAddressed(path, /^\d+$/.test(rawVersion) ? Number(rawVersion) : Number.NaN);
    },
    async pinTitle(path) {
      // Watek bez pliku briefu to sierota: wiersz powstaje z samej sciezki, a
      // `agent-turn` polyka pozniejszy NOT_FOUND w warn — wiec literowka w
      // `--brief` konczyla sie zielona, platna tura bez snapshotu.
      // `getBrief` przywraca 404 zanim cokolwiek powstanie.
      await briefs.getBrief(path, { full: true });
      return `Brief edit: ${path}`;
    },
  };
}

function buildPatchAdapter(deps: ArtifactsRouterDeps & { patch: PatchService }): ArtifactKindAdapter {
  const { patch: patches } = deps;
  return {
    list(query, executionState) {
      // 2.1.121 (M23 `m23akc01`): `?release=` replaces `?brief=`.
      const release = typeof query.release === 'string' ? query.release : undefined;
      // 2.2.47 (brief §1.3): `?state=` — compared by the service with the
      // RESOLVED `state` (predecessor `applied` included); `?applied=` is gone.
      const state = executionState as PatchState | undefined;
      // Maps listPatches()'s already-fetched frontmatter/hash directly — no
      // second frontmatter-indexer lookup or file_version query per row.
      return {
        rows: patches.listPatches({ release, state }).map((item) => ({
          path: item.path,
          frontmatter: item.frontmatter,
          hash: item.hash,
          updatedAt: item.lastModified,
        })),
      };
    },
    async get(path, read) {
      if ('full' in read) {
        // The editor projection: the whole file, as before.
        const p = await patches.getPatch(path, { full: true });
        return { path: p.path, frontmatter: p.frontmatter, body: p.body, content: p.content, hash: p.hash };
      }
      // 2.2.10 (spec-operation `get-patch`) — the operation projection is the
      // `rest` rendering of `get_patch`: the payload of the artifact read
      // contract (header, one view, `truncated`), with no `body` or `content`.
      return patches.getPatch(path, { ...read.args, channel: read.channel });
    },
    async updateContent(path, content, expectedHash) {
      const p = await patches.updateContent({ path, content, expectedHash });
      return { path: p.path, frontmatter: p.frontmatter, hash: p.hash };
    },
    // 2.2.47 (M36 `0wsf113n`): the route's ONLY header write — read, validation, derived
    // `applied`, `rejected_reason` removal and write in the service's per-path
    // `KeyedQueue`, the lock every other write of the patch file takes.
    async writeHeader(path, prepare) {
      const p = await patches.writeHeader({ path, prepare, changedBy: 'user' });
      return { path: p.path, frontmatter: p.frontmatter, hash: p.hash };
    },
    async pinTitle(path) {
      await patches.getPatch(path, { full: true });
      return `Patch: ${path}`;
    },
  };
}

function buildPlanAdapter(deps: ArtifactsRouterDeps & { plan: PlanService }): ArtifactKindAdapter {
  const { plan: plans, pageVersions } = deps;
  /**
   * 2.1.13 (M10 thread isolation) — every REST rendering of a plan row is an
   * EXTERNAL channel: the `path` is the caller's explicit address, and one
   * nothing resolves to is `PLAN_NOT_FOUND` (with this project's plans), never
   * the loader's generic NOT_FOUND nor a silently empty list.
   */
  const address = (path: string) => plans.assertAddressedPlan(path);
  return {
    list(query, executionState) {
      const search = typeof query.search === 'string' ? query.search : undefined;
      // `applied` is boolean, default false, without a predecessor: the
      // service's `applied === true` comparison IS the resolved value.
      const applied = executionState === undefined ? undefined : executionState === true;
      const order = parsePlanOrder(query.order);
      /*
       * 2.1.27 (M10 `m10api00`, `list_plans` rest: direct) — this route IS the
       * `list_plans` operation's rest rendering and the `/plans` page's list.
       * The ORDER is the owning module's (M10), never this endpoint's: by
       * default `created` — `created_at` ascending, immutable in the plan's
       * frontmatter (`q1txzrf0`), ties by `path` — and, since 2.1.167 (M36
       * `9p8nltkf`), `?order=updated` — the last change first, compared as
       * instants, ties by `path`. `?search=` matches the title or the path.
       * Maps listPlans()'s already-fetched frontmatter/hash directly — no
       * second frontmatter-indexer lookup or file_version query per row.
       */
      const rows = plans.listPlans({ search, applied, order }).map((item) => ({
        path: item.path,
        frontmatter: item.frontmatter,
        hash: item.hash,
        updatedAt: item.updatedAt,
      }));
      /*
       * The M39 implicit-matrix window (`8suur17i`) — `limit` / `offset`, taken
       * AFTER the `applied` filter over the stable order above. Applied only
       * when the caller asks, as for `list_briefs`: the unpaged list is what
       * the `/plans` page has always read. `total` (2.1.167) counts the rows
       * after the filters and before the window, answered next to `data`.
       * ASSUMPTION:dev-2701 — REST list = list_plans order, window only when asked.
       */
      const total = rows.length;
      if (query.limit === undefined && query.offset === undefined) return { rows, total };
      const { limit, offset } = parsePaging({
        limit: query.limit ?? String(rows.length),
        offset: query.offset,
      });
      return { rows: rows.slice(offset, offset + limit), total };
    },
    async get(path, read) {
      // 2.1.13 — the rest rendering of `get_plan`: an unknown path is PLAN_NOT_FOUND.
      if ('full' in read) {
        // The editor projection: the whole file, as before.
        const p = await plans.getByAddress(path, { full: true });
        return { path: p.path, frontmatter: p.frontmatter, body: p.body, content: p.content, hash: p.hash };
      }
      // 2.2.10 (spec-operation `get-plan`) — the operation projection is the
      // `rest` rendering of `get_plan`: the payload of the artifact read
      // contract (header with the plan's fields, one view, `truncated`), with
      // no `body` or `content`.
      return plans.getByAddress(path, { ...read.args, channel: read.channel });
    },
    async updateContent(path, content, expectedHash) {
      await address(path);
      await plans.updateContent({ path, content, expectedHash, changedBy: 'user' });
      const p = await plans.getByPath(path, { full: true });
      return { path: p.path, frontmatter: p.frontmatter, hash: p.hash };
    },
    async updateFrontmatter(path, frontmatter) {
      const title = typeof frontmatter.title === 'string' ? frontmatter.title : undefined;
      const applied = typeof frontmatter.applied === 'boolean' ? frontmatter.applied : undefined;
      // 2.1.13 — `mark_plan_applied`'s rest rendering: its row's codes are
      // PLAN_NOT_FOUND and INVALID_ARGUMENT, so a bad value is INVALID_ARGUMENT.
      if (frontmatter.applied !== undefined && applied === undefined) {
        throw new DomainError('INVALID_ARGUMENT', 'applied must be a boolean');
      }
      await address(path);
      /**
       * 0.2.15 — `threadId: null`, and deliberately not the plan's most recently
       * attached thread.
       *
       * This route is outside any thread's scope; there IS no author thread to
       * name. Substituting the last attach would publish a `plan:updated` whose
       * `threadId` is a guess that reads exactly like a fact, and consumers key
       * cache invalidation off `planPath` anyway.
       */
      const p = await plans.updateFrontmatter({
        path,
        patch: { title, applied },
        changedBy: 'user',
        threadId: null,
      });
      return { path: p.path, frontmatter: p.frontmatter, hash: p.hash };
    },
    // An unknown plan is PLAN_NOT_FOUND; the auto-title is the plan's own title, else its path.
    async pinTitle(path) {
      const p = await plans.getByAddress(path, { full: true });
      return typeof p.frontmatter.title === 'string' ? p.frontmatter.title : path;
    },
    // 2.1.13 — `list_plan_versions`' rest rendering. The order stays the REST
    // family's (newest first, what the version-history panel reads).
    async listVersions(path) {
      await address(path);
      return pageVersions.listVersions(path, plans.rootId);
    },
    // 2.1.13 — `get_plan_version`'s rest rendering: an unknown path is
    // PLAN_NOT_FOUND; a version off the plan's axis (not a positive integer, or
    // past its last version) is INVALID_ARGUMENT, as on the MCP rendering.
    async getVersion(path, rawVersion) {
      const version = Number(rawVersion);
      if (!Number.isInteger(version) || version <= 0) {
        throw new DomainError('INVALID_ARGUMENT', `version must be a positive integer, got ${JSON.stringify(rawVersion)}`);
      }
      await address(path);
      const detail = pageVersions.getVersion(path, version, plans.rootId);
      if (!detail) {
        const current = pageVersions.getLatestForPath(path, undefined, plans.rootId)?.version ?? 0;
        throw new DomainError(
          'INVALID_ARGUMENT',
          `version ${version} of plan '${path}' does not exist — the plan has ${current} version(s)`,
          current > 0 ? `pass a version from 1 to ${current}` : 'the plan has no versions yet',
        );
      }
      return detail;
    },
  };
}

/**
 * 2.1.74 — `ArtifactThreadCreateRequest`: an optional `name` (string). Absent or
 * null falls back to the kind's auto-title; any other shape is VALIDATION.
 */
function parseThreadCreateRequest(raw: unknown): ArtifactThreadCreateRequest {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError('VALIDATION', 'the request body must be an object');
  }
  const name = (raw as { name?: unknown }).name;
  if (name === undefined || name === null) return {};
  if (typeof name !== 'string') throw new DomainError('VALIDATION', 'name must be a string');
  return { name };
}

/**
 * Express splat (`/*`) puts ONLY the matched wildcard portion in
 * `req.params[0]`. Literal segments (`/versions`, `:version`, etc.) are
 * stripped automatically.
 */
function extractPath(params: unknown): string {
  const splat = (params as Record<string, string>)[0];
  if (!splat) throw new DomainError('VALIDATION', 'missing artifact path');
  return splat;
}

/**
 * 2.1.48 (M36 `r2nekhf5`, L4 `Widok`) — the detail route's two projections.
 *
 * - no `view` — the EDITOR's read: the whole file, no response budget, no
 *   window, never `truncated`. The editor saves by full replacement guarded by
 *   the whole file's `expectedHash`; content cut by the budget would pass that
 *   guard and overwrite the file with its fragment.
 * - `view=operation` — the `rest` rendering of `get_<kind>`: the artifact read
 *   contract's parameters in the query (2.2.10, M36 `9ughe5kw`, endpoint
 *   `get-api-artifacts-kind-path`) — `range` (a comma-separated list of
 *   windows `<start>-<end>`, a window with a character offset on its first
 *   line `<start>:<offset>-<end>`), `stat=true`, `query` / `regex` with the
 *   hit list's `limit` / `offset`, and `hash` — the response budget and its
 *   explicit degradation (`truncated` + a `truncationHint` retrying in the same
 *   query spelling under the same `view=operation`).
 *
 * The route parses only the SYNTAX. The number of windows, a window past the
 * end, an offset outside its first line, `stat` with a pattern and the
 * pattern itself are the contract core's refusals (`readArtifact`), one for
 * every channel.
 *
 * Any other `view`, and any contract parameter without `view=operation`, is a
 * 400 INVALID_ARGUMENT naming `view=operation` — never a silent fall back to
 * the default projection, which would hand a caller asking for a window the
 * very whole file it was avoiding.
 */
function parseDetailProjection(query: Record<string, unknown>): ArtifactDetailRead {
  const { view } = query;
  if (view === undefined) {
    const given = CONTRACT_QUERY_PARAMS.filter((name) => query[name] !== undefined);
    if (given.length > 0) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `${given.map((name) => `?${name}`).join(', ')} ${given.length === 1 ? 'is a parameter' : 'are parameters'} ` +
          'of the operation projection — pass with ?view=operation (omit them for the whole file)',
        'e.g. ?view=operation&range=1-400',
      );
    }
    return { full: true };
  }
  if (view !== 'operation') {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `unknown ?view ${JSON.stringify(view)} — the only view of this route is view=operation (omit it for the whole file)`,
      'e.g. ?view=operation&range=1-400',
    );
  }
  const args: ArtifactReadArgs = {};
  const range = parseRangeQuery(query.range);
  if (range !== undefined) args.range = range;
  const stat = parseStatQuery(query.stat);
  if (stat !== undefined) args.stat = stat;
  const q = singleStringQuery(query.query, 'query');
  if (q !== undefined) args.query = q;
  const regex = singleStringQuery(query.regex, 'regex');
  if (regex !== undefined) args.regex = regex;
  const limit = parseCountQuery(query.limit, 'limit');
  if (limit !== undefined) args.limit = limit;
  const offset = parseCountQuery(query.offset, 'offset');
  if (offset !== undefined) args.offset = offset;
  const hash = singleStringQuery(query.hash, 'hash');
  if (hash !== undefined) args.hash = hash;
  return { args, channel: 'rest' };
}

/** The seven parameters of the artifact read contract (M36 `9ughe5kw`), as the query names them. */
const CONTRACT_QUERY_PARAMS = ['range', 'stat', 'query', 'regex', 'limit', 'offset', 'hash'] as const;

/** A parameter given once, as a single value; given twice Express hands over an array. */
function singleStringQuery(raw: unknown, name: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `?${name} must be given once, as a single value`,
      `e.g. ?view=operation&${name}=…`,
    );
  }
  return raw;
}

/** `stat=true` — the outline view; `stat=false` is the same as omitting it. */
function parseStatQuery(raw: unknown): boolean | undefined {
  const value = singleStringQuery(raw, 'stat');
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new DomainError(
    'INVALID_ARGUMENT',
    `?stat must be 'true' or 'false', got ${JSON.stringify(value)}`,
    'e.g. ?view=operation&stat=true',
  );
}

/**
 * `limit` / `offset` of the hit list — a non-negative integer. Only the syntax
 * is checked here; the ceiling of `limit` is the core's paging rule.
 */
function parseCountQuery(raw: unknown, name: 'limit' | 'offset'): number | undefined {
  const value = singleStringQuery(raw, name);
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `?${name} must be a non-negative integer, got ${JSON.stringify(value)}`,
      `e.g. ?view=operation&query=TODO&${name}=${name === 'limit' ? 20 : 0}`,
    );
  }
  return Number(value);
}

/**
 * `range=<start>-<end>[,<start>-<end>…]` — the contract's list of windows, a
 * window with a character offset on its first line spelled
 * `<start>:<offset>-<end>` (taken only from a `truncationHint`). Rejected
 * loudly rather than ignored: a window silently dropped would answer with the
 * whole file, and a caller asking for a window because the file is too big
 * would get exactly the response it was trying to avoid. The list is handed
 * over as is: its length, its bounds against the file and the offset against
 * the first line are the core's to refuse.
 */
function parseRangeQuery(raw: unknown): ArtifactReadWindowArg[] | undefined {
  const value = singleStringQuery(raw, 'range');
  if (value === undefined) return undefined;
  const windows: ArtifactReadWindowArg[] = [];
  for (const part of value.split(',')) {
    const m = /^(\d+)(?::(\d+))?-(\d+)$/.exec(part.trim());
    if (!m) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `?range must be a comma-separated list of windows '<start>-<end>' (1-based, inclusive), ` +
          `a window with an offset '<start>:<offset>-<end>', got ${JSON.stringify(value)}`,
        'e.g. ?view=operation&range=10-40,90-120',
      );
    }
    windows.push(
      m[2] !== undefined
        ? { start: Number(m[1]), end: Number(m[3]), offset: Number(m[2]) }
        : { start: Number(m[1]), end: Number(m[3]) },
    );
  }
  return windows;
}

/** `?limit`/`?offset` with the family's defaults; anything non-numeric is a 400. */
function parsePaging(query: Record<string, unknown>): { limit: number; offset: number } {
  const read = (raw: unknown, name: string, fallback: number): number => {
    // `?limit=` with no value must not become `Number('') === 0`, which would
    // silently return an empty page instead of the default one.
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
      throw new DomainError('VALIDATION', `${name} must be a non-negative integer`);
    }
    return n;
  };
  return { limit: read(query.limit, 'limit', 20), offset: read(query.offset, 'offset', 0) };
}

export function artifactsRouter(deps: ArtifactsRouterDeps): Router {
  // The `:kind` param guard below admits only the kinds present here, so every
  // handler reads an adapter that exists.
  const adapters = {
    ...(deps.brief ? { brief: buildBriefAdapter({ ...deps, brief: deps.brief }) } : {}),
    ...(deps.patch ? { patch: buildPatchAdapter({ ...deps, patch: deps.patch }) } : {}),
    ...(deps.plan ? { plan: buildPlanAdapter({ ...deps, plan: deps.plan }) } : {}),
  } as Record<ArtifactKind, ArtifactKindAdapter>;

  const router = Router();

  /**
   * The whole of thread listing, for every kind: resolve the subject's
   * `chat_thread` column and hand it to the one `chat_thread` query. No
   * per-kind branch, no per-service projection.
   */
  const listThreads = (
    kind: ArtifactKind,
    path: string,
    paging: { limit: number; offset: number } = { limit: 20, offset: 0 },
  ): ArtifactThreadListItem[] =>
    deps.chat.listThreadsByArtifact({
      threadColumn: chatArtifact(kind).threadColumn,
      path,
      ...paging,
    });

  router.param('kind', (req, res, next, kind) => {
    if (!(kind in adapters)) {
      return next(new DomainError('UNKNOWN_ARTIFACT_KIND', `unknown artifact kind '${kind}'`));
    }
    next();
  });

  // GET /api/artifacts/:kind — list. Per-kind query parameters are declared in
  // LIST_QUERY_DECLARATIONS; anything undeclared is a 400 before the adapter runs.
  router.get('/:kind', (req, res, next) => {
    try {
      const kind = req.params.kind as ArtifactKind;
      const query = req.query as Record<string, unknown>;
      assertDeclaredListQuery(kind, query);
      const contract = artifactHeaderContract(kind);
      const executionState = parseExecutionStateFilter(contract, query);
      const result = adapters[kind].list(query, executionState);
      // 2.2.47 (brief §1.3, DTO `ArtifactListItem`): `frontmatter` carries the
      // RESOLVED execution state — the file and its `hash` stay as they are.
      const rows = result.rows.map((row) => ({ ...row, frontmatter: withResolvedExecutionState(contract, row.frontmatter) }));
      const { total } = result;
      res.json(total === undefined ? { data: rows } : { data: rows, total });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/artifacts/:kind/<path>/versions
  router.get('/:kind/*/versions', async (req, res, next) => {
    try {
      const kind = req.params.kind as ArtifactKind;
      const path = extractPath(req.params);
      const adapter = adapters[kind];
      const versions = adapter.listVersions
        ? await adapter.listVersions(path)
        : deps.pageVersions.listVersions(path, artifactRootId(kind));
      res.json({ data: versions });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/artifacts/:kind/<path>/versions/:version
  router.get('/:kind/*/versions/:version', async (req, res, next) => {
    try {
      const kind = req.params.kind as ArtifactKind;
      const adapter = adapters[kind];
      if (adapter.getVersion) {
        res.json({ data: await adapter.getVersion(extractPath(req.params), String(req.params.version)) });
        return;
      }
      const version = Number(req.params.version);
      if (!Number.isInteger(version) || version <= 0) {
        throw new DomainError('VALIDATION', 'version must be a positive integer');
      }
      const path = extractPath(req.params);
      const detail = deps.pageVersions.getVersion(path, version, artifactRootId(kind));
      if (!detail) throw new DomainError('VERSION_NOT_FOUND', `version ${version} not found`);
      res.json({ data: detail });
    } catch (err) {
      next(err);
    }
  });

  // PUT /api/artifacts/:kind/<path>/content — full replace, optimistic concurrency.
  router.put('/:kind/*/content', async (req, res, next) => {
    try {
      const kind = req.params.kind as ArtifactKind;
      const path = extractPath(req.params);
      const body = (req.body ?? {}) as { content?: string; expectedHash?: string };
      if (typeof body.content !== 'string') {
        throw new DomainError('VALIDATION', 'content is required');
      }
      if (typeof body.expectedHash !== 'string') {
        throw new DomainError('VALIDATION', 'expectedHash is required for content updates');
      }
      const out = await adapters[kind].updateContent(path, body.content, body.expectedHash);
      res.json({ data: out });
    } catch (err) {
      next(err);
    }
  });

  // PATCH /api/artifacts/:kind/<path>/frontmatter — only the mutable fields of
  // the root kind's header contract are accepted; anything else -> 400 IMMUTABLE_FIELD.
  // 2.1.57 (M36 `m36l4fam`): no `expectedHash` — each kind's service merges the
  // sent keys into the file it reads under its per-path lock, so a concurrent
  // content save or second frontmatter write is never lost.
  // ASSUMPTION:dev-0003 request/response DTO binding kept (ArtifactFrontmatterUpdateRequest in);
  // ASSUMPTION:dev-0005 the answer stays echo-free `{ path, frontmatter, hash }` (ArtifactWriteResponse).
  router.patch('/:kind/*/frontmatter', async (req, res, next) => {
    try {
      const kind = req.params.kind as ArtifactKind;
      const path = extractPath(req.params);
      const body = (req.body ?? {}) as Partial<ArtifactFrontmatterUpdateRequest>;
      const frontmatter = body.frontmatter ?? {};
      // 2.2.8 (M36 `m36l4fam`, brief §6): the mutable fields come from the
      // root-kind declaration of the subject — `headerContractOf` of the
      // subject's root kind (plans: title, applied; briefs: implemented;
      // patches: state, rejected_reason) — never from an artifact registry. The
      // route knows no field names: adding a field to the kind's contract does
      // not touch it. 2.2.47 (M36 `7kzxldee`): the guard validates values and the
      // companion rule too (see {@link assertFrontmatterKeysAndValues}).
      // 2.2.47 (M36 `0wsf113n`): read, the merged-state companion check, the
      // derived predecessor, the companion removal and the write are one
      // critical section under the kind's per-path lock when the kind offers
      // `writeHeader` (patch); plan and brief, which declare neither
      // predecessor nor companion, merge under their own per-path lock.
      // The version axis is that same declaration's (`inVersionAxis: false`):
      // the version write compares bodies only, so a header-only write adds no
      // version (M36 `w0gma02l`).
      const rootKind = chatArtifact(kind).rootKind;
      const contract = headerContractOf(rootKind);
      if (!contract) throw new Error(`root kind '${rootKind}' declares no header contract`);
      assertFrontmatterKeysAndValues(contract, frontmatter);
      const adapter = adapters[kind];
      if (adapter.writeHeader) {
        const out = await adapter.writeHeader(path, (fileHeader) => {
          if (frontmatterWriteNeedsCompanionCheck(contract, frontmatter)) {
            assertFrontmatterCompanions(contract, frontmatter, fileHeader);
          }
          return mergeFrontmatterWrite(contract, frontmatter, fileHeader);
        });
        res.json({ data: out });
        return;
      }
      if (frontmatterWriteNeedsCompanionCheck(contract, frontmatter)) {
        const current = (await adapters[kind].get(path, { full: true })) as ArtifactResponse;
        assertFrontmatterCompanions(contract, frontmatter, current.frontmatter ?? {});
      }
      if (!adapter.updateFrontmatter) throw new Error(`artifact kind '${kind}' has no header write`);
      const out = await adapter.updateFrontmatter(path, frontmatter);
      res.json({ data: out });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/artifacts/:kind/<path>/threads — 0.1.139: the generic listing of
  // every top-level thread referencing this artifact (transagent bankas, which
  // carry a parent_thread_id, are excluded), newest activity first.
  router.get('/:kind/*/threads', (req, res, next) => {
    try {
      const kind = req.params.kind as ArtifactKind;
      const path = extractPath(req.params);
      const paging = parsePaging(req.query as Record<string, unknown>);
      res.json({ data: listThreads(kind, path, paging) });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/artifacts/:kind/<path>/threads — 2.2.8 (M36 m36bind01): one pin
  // mode for every subject — each call founds a NEW thread with the subject's
  // column set to <path> and never touches the artifact's earlier threads. A
  // missing artifact file is a 404 before any row is inserted. The answer is the
  // new thread's metadata (the `POST /api/threads` shape), plus `threadId` (= `id`)
  // kept for the callers that read it (`c4s agent`, the client API wrappers).
  router.post('/:kind/*/threads', async (req, res, next) => {
    try {
      const kind = req.params.kind as ArtifactKind;
      const path = extractPath(req.params);
      const body = parseThreadCreateRequest(req.body);
      const autoTitle = await adapters[kind].pinTitle(path);
      const thread = pinArtifactThread(deps.chat, kind, path, body.name ?? autoTitle, deps.contextTypes);
      res.json({ data: { ...thread, threadId: thread.id } });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/artifacts/:kind/<path>[?view=operation[&range=a-b,c-d&stat&query|regex&limit&offset&hash]]
  // — detail, in two projections (2.1.48, 2.2.10; see parseDetailProjection). Must be LAST so the
  // more specific /versions, /content, /frontmatter, /threads routes match first.
  router.get('/:kind/*', async (req, res, next) => {
    try {
      const kind = req.params.kind as ArtifactKind;
      const path = extractPath(req.params);
      // 0.1.139: `threads` is NOT merged in here any more. The pre-M36 detail
      // routes carried it because the detail pages read `.threads` off this
      // call; they now all use `GET .../threads` (which pages properly), so
      // merging it meant a second chat_thread scan per detail fetch whose
      // result nothing read — and one silently capped at the default limit.
      const detail = await adapters[kind].get(path, parseDetailProjection(req.query as Record<string, unknown>));
      // 2.2.47 (brief §1.3): both projections carry the RESOLVED execution
      // state in `frontmatter`; the file and its `hash` are untouched.
      const fm = (detail as { frontmatter?: unknown }).frontmatter;
      const data =
        fm && typeof fm === 'object' && !Array.isArray(fm)
          ? { ...detail, frontmatter: withResolvedExecutionState(artifactHeaderContract(kind), fm as Record<string, unknown>) }
          : detail;
      res.json({ data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
