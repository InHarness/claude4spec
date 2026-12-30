import type { TodoItem, UsageStats } from '@inharness-ai/agent-adapters';
import type { GitCommitStatus, GitConflictKind, GitPushField, GitSyncField } from './git.js';
import type { DiffOp } from './plugin-host/data-schema.js';
import type { WorkflowRunQueueExitTrace, WorkflowRunQueuePosition } from './workflow-runs.js';

export type { TodoItem, UsageStats };
export type { DiffOp };

/**
 * An entity type id, kebab-case — plus the pseudo-type `section`, which is not
 * an entity but shares the versioning and reference surfaces.
 *
 * 0.2.11: a plain `string`, not a union, for the same reason as
 * {@link RawEntityType} on the server. The union enumerated seven types the host
 * happened to know about, three of which (`endpoint`, `dto`, `database-table`)
 * are contributed by plugins the host must not name. Nearly every use was
 * already `type as EntityType` on a string the registry had just validated, so
 * the union bought no safety — it only made plugin types unrepresentable in the
 * very APIs meant to carry them.
 */
export type EntityType = string;
export type ChangedBy = 'user' | 'agent';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Response of `GET /api/entities/counts` (endpoint `get-api-entities-counts`):
 * ONE map `{ counts: { [entityType]: number } }` — type → number of entities —
 * for the types ACTIVE in the current project only (an inactive type has no
 * entry), each counted under its manifest's default predicate. Feeds the
 * sidebar ELEMENTS badges so a page view doesn't fetch full entity lists just
 * to read their length.
 */
export interface EntityCountsResponse {
  counts: Record<string, number>;
}

export type EndpointDtoRelation = 'request' | 'response' | 'error';

export interface EndpointDtoLink {
  dtoSlug: string;
  dtoName: string;
  relation: EndpointDtoRelation;
  statusCode: number | null;
}

export interface Endpoint {
  slug: string;
  method: HttpMethod;
  path: string;
  summary: string;
  description: string | null;
  tags: string[];
  dtos: EndpointDtoLink[];
  createdAt: string;
  updatedAt: string;
}

export interface EndpointCreateInput {
  method: HttpMethod;
  path: string;
  summary?: string;
  description?: string;
  tags?: string[];
}

export interface EndpointUpdateInput {
  method?: HttpMethod;
  path?: string;
  summary?: string;
  description?: string | null;
  tags?: string[];
  newSlug?: string;
}

export interface EndpointListQuery {
  tags?: string[];
  tagFilter?: 'and' | 'or';
  search?: string;
  limit?: number;
  offset?: number;
}

export interface EndpointDeleteResult {
  deleted: true;
  brokenReferences: BrokenReference[];
}

export interface BrokenReference {
  pagePath: string;
  tagType: string;
  line: number;
  slug?: string;
  type?: EntityType;
}

export interface DtoField {
  name: string;
  type: string;
  required: boolean;
  description?: string;
}

export interface DtoExample {
  name: string;
  summary?: string;
  value: unknown;
}

export interface DtoEndpointLink {
  endpointSlug: string;
  method: HttpMethod;
  path: string;
  relation: EndpointDtoRelation;
  statusCode: number | null;
}

export interface Dto {
  slug: string;
  name: string;
  description: string | null;
  fields: DtoField[];
  examples: DtoExample[];
  tags: string[];
  endpoints: DtoEndpointLink[];
  createdAt: string;
  updatedAt: string;
}

export interface DtoCreateInput {
  name: string;
  description?: string;
  fields?: DtoField[];
  examples?: DtoExample[];
  tags?: string[];
  /** Optional explicit slug — used by M17 restore to preserve identity (decyzja 4). */
  slug?: string;
}

export interface DtoUpdateInput {
  name?: string;
  description?: string | null;
  fields?: DtoField[];
  examples?: DtoExample[];
  tags?: string[];
  newSlug?: string;
}

export interface DtoListQuery {
  tags?: string[];
  tagFilter?: 'and' | 'or';
  search?: string;
  limit?: number;
  offset?: number;
}

export interface DtoDeleteResult {
  deleted: true;
  brokenReferences: BrokenReference[];
}

export interface ReferenceHit {
  /** 0.1.96: which root the referencing page lives in. */
  rootId: string;
  pagePath: string;
  tagType: string;
  line: number;
  raw: string;
}

/*
 * 0.2.11: the nine `DatabaseTable*` interfaces that stood here are GONE.
 *
 * `database-table` is contributed by an EXTERNAL plugin, so the host holding its
 * field-level schema -- columns, indexes, foreign keys, its create/update/list
 * shapes -- was the type system's version of the same privilege this release
 * removes everywhere else. The plugin owns those shapes and declares them in its
 * own `data.schema`.
 *
 * Eight of the nine had no importer anywhere in the repo. The ninth,
 * `DatabaseTable`, was used by `snapshot-to-entity.ts` to rebuild a deleted
 * entity's card, which is now one generic adapter that names no type at all.
 */

/*
 * 0.2.18: the `UiView*` and `DesignSystem*` interfaces that stood here are GONE,
 * for the reason the nine `DatabaseTable*` ones above went.
 *
 * Both types are contributed by the built-in envelope
 * `c4s-plugin-frontend-mockups`, so the host holding their field-level shapes --
 * params, token groups, modes, their create/update/list inputs -- was the type
 * system's version of the privilege the envelope migration removes. The envelope
 * owns them, in its own `src/types.ts`, beside the `data.schema` that validates
 * the same fields at the router.
 *
 * `ResolvedTokenValue` and `UNRESOLVED_TOKEN` went with them: both are the
 * design-system alias resolver's vocabulary, and the resolver itself moved out
 * of `shared/design-system.ts` into the envelope.
 *
 * Nothing in the host imported any of them once the two entity trees left `src/`.
 */

/*
 * 2.1.63 — the `Diagram*` types left with the type itself: `diagram` ships in
 * the prebuilt `diagrams` envelope (`plugins/c4s-plugin-diagram/`), which owns
 * its record shape. Nothing in the host reads a diagram's fields.
 */

export interface Tag {
  slug: string;
  name: string;
  color: string | null;
  description: string | null;
  /** Per-entity-type counts. Keys are plugin types; absent type = 0. */
  counts: Record<string, number>;
  createdAt: string;
  updatedAt: string;
}

/** M34/L11: `GET /api/tags` response item shape, as named in the plugin-facing DTO. */
export type TagListItem = Tag;

export interface TagCreateInput {
  name: string;
  color?: string;
  description?: string;
}

export interface TagUpdateInput {
  name?: string;
  color?: string | null;
  description?: string | null;
}

/**
 * DTO `entity-version-meta` — the light meta of one entity version (no
 * snapshot data), the row of the version list. M13 owns the row; M17 adds
 * `releaseId`.
 */
export interface EntityVersionMeta {
  version: number;
  /** 'user' | 'agent' */
  changedBy: ChangedBy;
  // ASSUMPTION:dev-0001 — the DTO declares `changeSummary: string` (required);
  // the column is nullable and legacy/no-summary captures carry `null`, so the
  // row keeps `string | null` rather than inventing an empty summary.
  changeSummary: string | null;
  /** ISO 8601 timestamp */
  createdAt: string;
  /**
   * M17 (2.1.25): the id of the release this version belongs to; `null` for a
   * change not yet released (`release_id IS NULL`). Every row the version list
   * returns carries the field — `null` is emitted, never omitted. It is the
   * same key the plugin-facing `useReleases()` mirror maps to a release name.
   */
  releaseId?: number | null;
}

export interface VersionListItem extends EntityVersionMeta {
  /** M17: kind of mutation captured. Null/absent for legacy rows. */
  op?: 'create' | 'update' | 'delete';
}

/**
 * Declared 200 response of `GET /api/entities/:type/:slug/versions` — the
 * version list, one `EntityVersionMeta` row per captured version, newest first.
 */
export interface EntityVersionListResponse {
  versions: EntityVersionMeta[];
}

export interface VersionDetail extends VersionListItem {
  entityType: EntityType;
  /** M29: slug is the sole entity identity; versions are keyed by (entityType, entitySlug, version). */
  entitySlug: string;
  data: unknown;
  /** M17: `serializer.version` at time of capture. Null/absent for legacy rows. Lets callers detect a serializer upgrade between two captured versions (see `RawDeltaEntityChange._serializerVersionMismatch`). */
  serializerVersion?: string | null;
}

// --- M17: Spec Snapshots & Releases ---

/**
 * 2.1.47 (M17 m17reldisk, dto `release` field `acceptedShadow`): the shadow a
 * release accepted — the shadow `id` (its ref name without `refs/runs/`) and the
 * `tipSha` that was previewed and merged.
 */
export interface AcceptedShadow {
  id: string;
  tipSha: string;
}

export interface Release {
  id: number;
  name: string;
  description: string;
  createdBy: ChangedBy;
  createdAt: string;
  /**
   * 2.1.47: the accepted shadow, `null` for every release that did not accept
   * one — including one made by a plain `createRelease`. Additive: optional so a
   * consumer from before the field (and a hand-built `Release`) stays valid.
   */
  acceptedShadow?: AcceptedShadow | null;
}

export interface ReleaseCountBreakdown {
  entities: Record<string, number>;     // per-type counts (endpoint, dto, ...)
  pages: number;
  total: number;
}

export interface ReleaseDetail extends Release {
  countBreakdown: ReleaseCountBreakdown;
}

/**
 * 2.1.139 (dto `release-create-request`, M17 `1gm93tt7`) — body of
 * `POST /api/releases`. `acknowledgedRunId` is a human's consent that the
 * release absorbs the work of the `running` workflow run with that id: it
 * lifts `409 RELEASE_WORKFLOW_RUNNING` only when exactly that run is running,
 * and is ignored when no run is. A declaration of consent, not its proof — the
 * server does not know the caller. Only the REST channel carries it; the MCP
 * `release_create` tool has no such field.
 */
export interface CreateReleaseRequest {
  name: string;
  description: string;
  acknowledgedRunId?: string;
}

/**
 * M28: body of `POST /api/releases` and the MCP `release_create` result.
 * `ReleaseDetail` plus the best-effort `git commit` outcome (dto `release`,
 * field `gitSync`). 2.1.14 (M17 hybasevj): `null` when the `commitOnRelease`
 * gate did not let it through — no repo, or detached/unborn HEAD; `skipped`
 * when the commit ran with nothing to do. 2.1.131 (M17 18dkumzo): the commit
 * lands on the current HEAD — the field carries `status`, `sha?`, `branch?`,
 * `message?`, `recovery?`, never `switched`.
 * Not persisted (no column on the `release` table); present only on the
 * synchronous create response. The UI reacts only to `status: 'error'`.
 */
export interface CreateReleaseResponse extends ReleaseDetail {
  gitSync?: GitSyncField<GitCommitStatus>;
  /**
   * 2.1.55 (dto `release`, M17 18dkumzo): the best-effort `git push` after the
   * release commit (`pushOnRelease(gitSync)`), separate from `gitSync`. `null`
   * only when `gitSync` is other than `committed` (2.1.158: no config switch —
   * every committed release commit is pushed). `UpdateReleaseResponse` never
   * carries it (nor `gitSync`). 2.1.91 (dto `release`, M17 w6cocvik / g4rsukyw): also on the
   * shadow acceptance's answer — the push of its merge commit, run by the
   * acceptance's channel after the sequence, outside the release mutex; no
   * longer always `null` there.
   */
  gitPush?: GitPushField;
}

/**
 * 2.1.47 (dto `shadow-accept-request`, M17 `aae2vgem`) — body of
 * `POST /api/shadow-accept`: accept a shadow as a new release. `name` and
 * `description` are validated as in `POST /api/releases` before anything
 * touches the repository. Both SHAs come from the preview
 * (`ShadowDiffResponse.shadow.tipSha` / `.head.sha`) and are required: either
 * one differing from the current state is `409 ACCEPT_STALE`. The request
 * never carries `acceptedShadow` nor the shadow's entity versions — only the
 * operation sets them.
 * 2.1.121 (M56 `aae2vgem`, `22u3o5bx`): the shadow is accepted as new
 * releases in every project of `releaseProjects`; `name` and `description`
 * are shared by all of them and validated in each. The repository is named by
 * `repoRoot` — the route lies outside the project prefix.
 */
export interface ShadowAcceptRequest {
  /** 2.1.121 (M56 `22u3o5bx`): the absolute root of the repository holding the shadow — as the shadow list names it. */
  repoRoot: string;
  /** The shadow id — the ref name without `refs/runs/`, e.g. `<runId>/work`; in the body because it may contain `/`. */
  ref: string;
  name: string;
  description: string;
  /** The shadow tip SHA the preview was computed on — the SHA that is merged, not the ref's current value. */
  expectedTipSha: string;
  /** The HEAD SHA the preview was computed on. */
  expectedHeadSha: string;
}

/**
 * 2.1.121 (dto `shadow-accept-response`, M56 `aae2vgem`) — the `201` answer of
 * `POST /api/shadow-accept`: the releases the acceptance created, one per
 * project of `releaseProjects` in the order of the release mutexes (each with
 * `acceptedShadow` set, without `gitSync`/`gitPush`), and the result of the ONE
 * merge commit carrying all their markers and of the ONE push after it. A
 * failed merge commit after the point of no return is no failure of the route:
 * the releases exist, `gitSync.status: 'error'` carries `recovery.kind: 'merge-open'`.
 */
export interface ShadowAcceptResponse {
  /** Never empty. */
  releases: Array<{ projectId: string; projectName: string; release: ReleaseDetail }>;
  gitSync?: GitSyncField<GitCommitStatus>;
  gitPush?: GitPushField;
}

/**
 * 2.1.97 (dto `shadow-reject-request`, M56 `a6jfkb91`) — body of
 * `POST /api/shadow-reject`: reject a shadow together with the ancestors of
 * its chain. Both guards come from the preview (`ShadowDiffResponse`) and are
 * required: a tip differing from the current one, or a set differing from the
 * current rejection set (M56 `r1eeccsx`), is `409 REJECT_STALE` (`e1z9y2lb`).
 */
export interface ShadowRejectRequest {
  /** 2.1.121 (M56 `22u3o5bx`): the absolute root of the repository holding the shadow — as the shadow list names it. */
  repoRoot: string;
  /** The shadow id — the ref name without `refs/runs/`, e.g. `<runId>/work`; in the body because it may contain `/`. */
  ref: string;
  /** The tip SHA of the rejected shadow the preview was computed on. */
  expectedTipSha: string;
  /** The whole rejection set from the preview's `rejectSet`, the rejected shadow included; only these pairs are deleted. */
  expectedRejectSet: Array<{ id: string; tipSha: string }>;
}

/**
 * 2.1.97 (dto `shadow-reject-response`) — the `200` answer of
 * `POST /api/shadow-reject`. `outcome` is the result of the ref-deletion
 * primitive (M28 `kbmq3tvb`); the other results map onto error codes
 * (M56 `e1z9y2lb`). The error envelope `{ error, code }` belongs to the API
 * convention, not to this DTO.
 */
export interface ShadowRejectResponse {
  /** The ids of the deleted shadows; for `remote-only` — deleted on the remote. */
  rejected: string[];
  /**
   * `deleted` — the refs are gone from the remote and locally; `local-only` —
   * a branch without an upstream, the refs are gone locally only and may come
   * back after Fetch; `remote-only` — gone from the remote, the next Fetch
   * cleans up the local ones.
   */
  outcome: 'deleted' | 'local-only' | 'remote-only';
  /** The cause of the failed local deletion; present only with `outcome: 'remote-only'`. */
  message?: string;
}

/**
 * Body of `PATCH /api/releases/:name` (dto `release`). 2.1.125 (M17
 * `aqx0bod3`): the edit of the latest release commits nothing, so the answer
 * is the plain `ReleaseDetail` with its current `countBreakdown` — no
 * `gitSync`, no `gitPush`.
 */
export type UpdateReleaseResponse = ReleaseDetail;

export interface SpecSnapshotEntityRow {
  type: string;
  slug: string;
  op: 'create' | 'update' | 'delete';
  data: unknown;
}

export interface SpecSnapshotPageRow {
  path: string;
  op: 'create' | 'update' | 'delete';
  data: unknown;
}

/**
 * Dto `spec-snapshot` (2.2.47): `release` is `{ id, name, description,
 * createdBy, createdAt, acceptedShadow }` — camelCase, without
 * `countBreakdown`, `gitSync` and `gitPush`. The MCP `release_show` header
 * keeps its own snake_case shape (`MCPSpecSnapshot`, see release-tools types).
 */
export interface SpecSnapshot {
  release: Release;
  serializer_versions: Record<string, string>;
  entities: SpecSnapshotEntityRow[];
  pages: SpecSnapshotPageRow[];
}

/**
 * One entity's row in a delta: its identity, plus the delta itself.
 *
 * 0.2.31 — `changes` is the closed eight-operation dictionary rather than a
 * per-type bag of differently-named keys, and `raw` is gone with the deep-diff
 * mode that used to fill it. `op` spells the state `updated`, matching the
 * `EntityDiff` envelope this row carries; the PAGE-side `FileDiff`
 * keeps `modified`, because that vocabulary belongs to M02's `FileDiff` and
 * pages have no logical schema to generate a delta from.
 */
export interface RawDeltaEntityChange {
  type: string;
  slug: string;
  op: 'created' | 'deleted' | 'updated' | 'noop';
  /**
   * 2.1.118 — with `rejected` present, computed on the file-shaped payload of
   * the refused side (the consumer tells that case by the marker).
   */
  changes: DiffOp[];
  /** A difference of payload versions between the sides — not a refusal. */
  _serializerVersionMismatch?: { type: string; from: string | null; to: string | null };
  /**
   * 2.1.118 (M17 `87eua06x`, dto `raw-delta`) — present IFF the payload upgrade
   * chain refused a step for this entity's file on either side of the window.
   * The entity is not skipped: the refused side's payload is kept in the
   * shape of the file. Same shape and condition as `MCPEntityDelta.rejected`.
   */
  rejected?: RejectedPayloadMarker;
}

/**
 * 2.1.118 (M17 `87eua06x`) — the refusal marker of a release-read row: the
 * M47 chain's `StepRefusal` (`payload-upgrade.ts`) as the row carries it — the
 * version the file was written under, the version the chain was asked to reach,
 * and why it refused. Built by `rejectedMarkerOf` (`release-read.ts`).
 */
export interface RejectedPayloadMarker {
  fromVersion: number;
  toVersion: number;
  reason: string;
}

/**
 * 2.0.0 — the identity of one page-diff entry (M02 `FileDiff`), from the shared
 * section parser.
 *
 * `anchor`: `'~preamble'` for the preamble; `null` for a heading without an
 * anchor (added/removed only — it has no identity to pair across sides, and is
 * identified by `heading`). `heading`/`level`: `null` for the preamble.
 * `parent`: the parent section's anchor (side `b` for added/modified, `a` for
 * removed); `null` at the top level, when the parent has no anchor, and for the
 * preamble.
 */
export interface SectionKey {
  kind: 'section' | 'preamble';
  anchor: string | null;
  heading: string | null;
  level: number | null;
  parent: string | null;
  /**
   * Headings of the ancestors, outermost first, on the same side as `parent`.
   * `[]` at the top level and for the preamble. Beyond the brief's `SectionKey`:
   * `parent` names only the direct parent, which need not be in the diff, so a
   * reader rendering a subsection row (Release Detail) could not name its
   * ancestors without it.
   */
  headingPath: string[];
}

/** An added/removed entry: `content` is the OWN body only (subsections are their own entries). */
export type FileDiffSection = SectionKey & { content: string };

export interface LineDiffLineLite {
  op: 'keep' | 'added' | 'removed';
  content: string;
}

export interface LineDiffLite {
  lines: LineDiffLineLite[];
}

/** A modified entry: `line_diff` covers the OWN body only. Mandatory in M17 decyzja 10 wariant C. */
export type FileDiffModifiedSection = SectionKey & { line_diff: LineDiffLite };

export interface MovedSectionLite {
  anchor: string;
  from_position: number;
  to_position: number;
}

export interface PageXmlRefLite {
  tagType: string;
  attributes: Record<string, string>;
  position: number;
}

export interface FrontmatterDiffLite {
  added: Record<string, unknown>;
  removed: Record<string, unknown>;
  changed: Array<{ key: string; from: unknown; to: unknown }>;
}

export interface XmlRefsDiffLite {
  added: PageXmlRefLite[];
  removed: PageXmlRefLite[];
}

/**
 * M02 — one page's diff between two states. 2.0.0: also the page entry of a
 * release delta (`RawDelta.pages: FileDiff[]`) — the former page-delta shape is
 * gone; the diff reaches the client as the serializer computed it.
 */
export interface FileDiff {
  /**
   * The page's root — first half of its full key `<rootId>/<path>`. A page's
   * identity in history is the pair (rootId, path); `path` alone can collide
   * across roots.
   */
  rootId: string;
  /** Path relative to the page's root. */
  path: string;
  op: 'created' | 'deleted' | 'modified' | 'noop';
  added_sections: FileDiffSection[];
  removed_sections: FileDiffSection[];
  modified_sections: FileDiffModifiedSection[];
  moved_sections: MovedSectionLite[];
  frontmatter_diff: FrontmatterDiffLite | null;
  xml_refs_diff: XmlRefsDiffLite | null;
}

/**
 * The reserved release name standing for the live, not-yet-released state.
 *
 * It is a literal on THREE surfaces that must agree — the `:to` segment of `GET
 * /api/releases/:from/diff/:to`, the `toReleaseName` argument of the MCP tool
 * `release_diff`, and the `RawDelta.to.name` both unreleased engine paths stamp
 * — which is why it lives here rather than in any one of them, and why
 * `createRelease` refuses it: without the reservation the argument would carry
 * two possible readings, settled at runtime by whatever happens to be in the
 * database.
 */
export const CURRENT_RELEASE_NAME = 'current';

/**
 * 0.2.112: upper bound on a release description, in Unicode code points after
 * trim. Enforced on write only (`createRelease` / `updateRelease`), never on read.
 */
export const MAX_RELEASE_DESCRIPTION_LENGTH = 500;

/**
 * The one measure {@link MAX_RELEASE_DESCRIPTION_LENGTH} is checked against —
 * Unicode code points (not UTF-16 units) of the TRIMMED description. Shared by the
 * server guard and the client counter so the two can never count differently.
 */
export function releaseDescriptionLength(description: string): number {
  return [...description.trim()].length;
}

/**
 * 2.1.121 (dto `raw-delta`, M17 `87eua06x`) — one file of a release-flag root
 * whose kind has no structural diff (neither `pages` nor `entities`; the code
 * root, for instance). A text file carries `line_diff`; a binary one carries no
 * `line_diff`, only the byte sizes of both sides (`null` on the side where the
 * file is absent).
 */
export interface RawDeltaFileChange {
  rootId: string;
  /** Path relative to the root. */
  path: string;
  op: 'create' | 'update' | 'delete';
  line_diff?: LineDiffLite;
  binary?: { fromSize: number | null; toSize: number | null };
}

export interface RawDelta {
  /** `null` = synthetic empty state (comparing against "nothing"). */
  from: { id: number; name: string } | null;
  to: { id: number; name: string };
  entities: RawDeltaEntityChange[];
  /** 2.0.0 — one `FileDiff` per page. */
  pages: FileDiff[];
  /**
   * 2.1.121 — the `files` dimension, computed from git alone: one entry per
   * changed file of a release-flag root without a structural diff. `[]` when the
   * project has no such root.
   */
  files: RawDeltaFileChange[];
}

/**
 * 2.1.46 (dto `shadow-diff-response`, M17 `jssreefn`) — `GET /api/shadow-diff`:
 * what the master's specification becomes once the shadow is accepted, in the
 * raw shape of the UI render. `entities` / `pages` have the shape of the
 * `RawDelta` fields of those names; instead of a `from`/`to` release pair the
 * response carries the SHAs it was computed on (it is not reproducible — it
 * moves with HEAD and with a rewrite of the shadow, `856sq0nw`).
 */
export interface ShadowDiffResponse {
  /** `merge` — delta `HEAD → trial-merge result`; `shadow-only` — delta `merge-base..tip` (the trial merge conflicted or is unavailable). */
  mode: 'merge' | 'shadow-only';
  /** The shadow id (ref name without `refs/runs/`) and the tip SHA the result was computed on. */
  shadow: { id: string; tipSha: string };
  /**
   * 2.1.68 (dto `shadow-diff-response`, M28 `dadc3w49`): the ids of the
   * terminal shadows that supersede the compared one. Present only on a
   * superseded shadow — a superseded shadow is not a refusal of the
   * comparison, it can be compared but not accepted.
   */
  supersededBy?: string[];
  /**
   * 2.1.97 (dto `shadow-diff-response`, M56 `r1eeccsx`): the reject set — the
   * (id, tip SHA) pairs of the shadows that would vanish together with the
   * compared one on a rejection, the compared one included (first). Present
   * only on a shadow WITHOUT `supersededBy`: a superseded shadow can be
   * neither rejected nor accepted.
   */
  rejectSet?: Array<{ id: string; tipSha: string }>;
  /**
   * 2.1.100 (dto `shadow-diff-response`, M56): the entry plan of the Run that
   * produced the shadow — its project and plan file path, read off the `input`
   * of the Run's record IN THE SHADOW TIP (never the local Run registry).
   * Present only for a `<runId>/work` shadow whose Run started from a plan
   * with a path without `/` ending in `.md`, in a project of this workspace.
   * Its absence is never a refusal; it is never sent as `null`.
   */
  plan?: { projectId: string; path: string };
  /**
   * 2.1.176 (dto `shadow-diff-response`, M56 `7mnfazxx`): the state of the
   * Remote Run's workflow run at the loop's exit, off the handoff of the Run's
   * record IN THE SHADOW TIP. Absent for a shadow outside a Remote Run, a
   * missing or unreadable record and a record without a handoff. Never a
   * refusal, never gates the acceptance.
   */
  runState?: 'waiting' | 'interrupted' | 'done';
  /**
   * 2.1.176 (dto `shadow-diff-response`, M56 `7mnfazxx`): what stopped the
   * Remote Run, off its record in the shadow tip; absent when no signal went
   * or the record cannot be read. Never gates the acceptance.
   */
  stopSignal?: 'deadline' | 'cancel';
  /**
   * 2.1.110 (dto `shadow-diff-response`, M56 `zafy2bde`): the plan files the
   * shadow changes. 2.1.121: every plan file the shadow adds, modifies,
   * deletes or moves in the roots of kind `plans` of the repository's
   * projects — no exemptions; the list describes the preview and does not
   * gate the acceptance. `entryPlan: true` on the entry plan's item (`plan`,
   * M56 `1kvkuthm`), `entryPlanFlag: true` when its change sets `applied` to
   * `true`. `projectId` / `rootId` — the project and the root of kind `plans`
   * holding the file; `path` — repository-relative, the form of
   * `outsideProjectFiles` (it also addresses the file preview); `title` — the
   * plan's title off the header on the tip side (the base side for
   * `deleted`). Always present: `[]` for a shadow without plan changes.
   */
  planFiles: Array<{
    projectId: string;
    rootId: string;
    path: string;
    title: string;
    status: 'added' | 'modified' | 'deleted' | 'renamed';
    entryPlan?: boolean;
    entryPlanFlag?: boolean;
  }>;
  /**
   * 2.1.149 (dto `shadow-diff-response`, M56 `pd86miv4`, L13 set T): the
   * patch and brief files the shadow adds, modifies, deletes or moves in the
   * roots of kinds `patches` and `briefs` of the repository's projects, on
   * `merge-base..tip` in both modes. `projectId` / `rootId` / `rootKind` — the
   * project and the root holding the file; `path` — repository-relative, the
   * form of `outsideProjectFiles` (it also addresses the file preview). No
   * title and no source path of a move. Describes the preview and never gates
   * the acceptance. Always present: `[]` for a shadow without changes there.
   */
  artifactFiles: ShadowArtifactFile[];
  /** The HEAD SHA the result was computed on. */
  head: { sha: string };
  /** `merge-base(HEAD, tip)`. */
  base: { sha: string };
  /** Commits in `base..HEAD` — header information, not a mode. */
  masterAhead: number;
  /** Paths (repository-relative) in conflict in the trial merge; `[]` in `merge` mode. */
  conflicts: string[];
  /** `false` when the trial merge is unavailable because git is older than 2.38 — `mode` is then `shadow-only`. */
  mergePreview: boolean;
  /**
   * 2.1.121 (dto `shadow-diff-response`, M56 `nemiv2qh`, L13 set R): paths
   * (repository-relative, sorted) the shadow changes on `merge-base..tip`
   * outside the roots of the repository's projects and outside the record
   * directories of its own Remote Run and its ancestors. Non-empty forecasts
   * `ACCEPT_OUTSIDE_PROJECTS`.
   */
  outsideProjectFiles: string[];
  /**
   * 2.1.121 (dto `shadow-diff-response`, M56 `nemiv2qh`): the projects of the
   * repository the acceptance releases in — those whose release-flag roots
   * the shadow changes. Without one: the Remote Run's project with
   * `noContentChanges: true`; without a readable Remote Run record: `[]`,
   * which forecasts `ACCEPT_NO_RELEASE_PROJECT`.
   */
  releaseProjects: ShadowReleaseProject[];
  /** Whether the shadow changes anything in a root of kind `releases` of any project of the repository on `merge-base..tip`. */
  touchesReleases: boolean;
  /** The shadow's commits on `merge-base..tip` (newest first) — the raw material of a description hint. */
  commits: Array<{ sha: string; subject: string; body: string }>;
  /**
   * 2.1.121 (dto `shadow-diff-response`, M56 `jssreefn`): the delta grouped by
   * the projects of the repository the shadow changes.
   */
  projects: ShadowDiffProject[];
}

/** 2.1.149 (dto `shadow-diff-response`, field `artifactFiles`): one patch or brief file the shadow changes. */
export interface ShadowArtifactFile {
  projectId: string;
  rootId: string;
  rootKind: 'patches' | 'briefs';
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
}

/** 2.1.121 (dto `shadow-diff-response`, field `releaseProjects`): one project the acceptance releases in. */
export interface ShadowReleaseProject {
  projectId: string;
  projectName: string;
  /** `true` on the stand-in project (the Remote Run's) whose release carries no content change. */
  noContentChanges?: boolean;
}

/** 2.1.121 (dto `shadow-diff-response`, field `projects[].files`): one changed file of a project with a code root. */
export interface ShadowDiffFile {
  /** Repository-relative; for `renamed` the target path. */
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** The source path — only for `renamed`. */
  oldPath?: string;
}

/**
 * 2.1.121 (dto `shadow-diff-response`, field `projects`): the delta group of
 * one project of the repository. `kind: 'spec'` — a project with page and
 * entity roots: `entities`, `pages` (as in `RawDelta`) and `before` (the
 * "before" state of the deleted entities, read off the LEFT side of the
 * delta: `type → slug → the entity file's payload`); a project changed only
 * in roots without pages, entities and code (plans, patches) has a `spec`
 * group with empty lists. `kind: 'files'` — a project with a root of kind
 * `sources`: `files`, the list of the files with a difference.
 *
 * 2.1.139 (M56 `jssreefn`): every group carries `conflicts` — the paths of the
 * top-level `conflicts` lying in the roots of the group's project (the
 * project owning the path, as in `shadowPathOwner`); `[]` in `merge` mode.
 */
export interface ShadowDiffProject {
  projectId: string;
  projectName: string;
  kind: 'spec' | 'files';
  /** Repository-relative paths in conflict in the trial merge lying in this project's roots; `[]` in `merge` mode. */
  conflicts: string[];
  entities?: RawDeltaEntityChange[];
  pages?: FileDiff[];
  before?: Record<string, Record<string, Record<string, unknown>>>;
  files?: ShadowDiffFile[];
}

/**
 * 2.1.98 (dto `shadow-conflict-response`, M56 `m3ygqn8g`) — one conflict hunk:
 * a region where the master (`ours`) and the shadow (`theirs`) changed the
 * content differently. `start` holds the 1-based number of the hunk's first
 * line in each side's version (`base: null` when there is no base — add/add);
 * `contextBefore` / `contextAfter` hold up to 3 lines of context, never
 * repeated between hunks.
 */
export interface ShadowConflictHunk {
  start: { ours: number; base: number | null; theirs: number };
  contextBefore: string[];
  ours: string[];
  base: string[];
  theirs: string[];
  contextAfter: string[];
}

/**
 * 2.1.98 (dto `shadow-conflict-response`, M56 `m3ygqn8g`) — `GET
 * /api/shadow-conflict`: the conflict preview of one file of one shadow,
 * computed on the trial merge of HEAD with the shadow's tip. Not reproducible
 * (`856sq0nw`): it carries the tip and HEAD SHAs it was computed on.
 */
export interface ShadowConflictResponse {
  /** The conflicted file's path, as in the comparison's `conflicts`. */
  path: string;
  /** The kind of the file's conflict (M28 `ng0h4t5o`). */
  kind: GitConflictKind;
  /** The conflict hunks (`ours` = master, `theirs` = shadow); `[]` when `kind` is not `content`. */
  hunks: ShadowConflictHunk[];
  /** The entity's type and slug — only for the file of one entity in a root of kind `entities`. */
  entity?: { type: string; slug: string };
  /** The shadow id and the tip SHA the preview was computed on. */
  shadow: { id: string; tipSha: string };
  /** The HEAD SHA the preview was computed on. */
  head: { sha: string };
}

/**
 * 2.1.106 (dto `shadow-file-diff-response`, M56 `pxj5amp1`) — one hunk of the
 * preview of a file outside the specification: the shape of a
 * `ShadowConflictHunk` without the master's side. `base` is the merge-base's
 * side, `theirs` the shadow tip's; a side's first-line number is `null` when
 * that side does not exist (`added`, `deleted`).
 */
export interface ShadowFileDiffHunk {
  start: { base: number | null; theirs: number | null };
  contextBefore: string[];
  base: string[];
  theirs: string[];
  contextAfter: string[];
}

/**
 * 2.1.106 (dto `shadow-file-diff-response`, M56 `pxj5amp1`) — `GET
 * /api/shadow-file-diff`: the preview of one file outside the specification
 * that a shadow changes, between the merge-base and the shadow's tip.
 *
 * 2.1.139 (M56 `pxj5amp1`): also a plan file or a file of a code root (a path
 * of `projects[].files` of a group with a `sources` root); `left` names the
 * left side of the diff — `head` only for a code group's path in `merge` mode
 * (the right side is then the trial-merge result), `merge-base` otherwise.
 */
export interface ShadowFileDiffResponse {
  /** The file's path, as in the comparison's `outsideProjectFiles`, `planFiles` or `projects[].files` of a code group; for `renamed`, the target path. */
  path: string;
  /** The source path — only for `status: 'renamed'`. */
  oldPath?: string;
  /** The kind of the file's change between the sides of the diff. */
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** The left side of the diff: `head` only for a code group's path in `merge` mode (right side: the trial-merge result), `merge-base` otherwise. */
  left: 'merge-base' | 'head';
  /** Whether the file is binary; `true` → `hunks` is empty. */
  binary: boolean;
  /** The id of the workspace project whose directory holds the path — only when there is one. */
  projectId?: string;
  /** The name of the workspace project whose directory holds the path — only when there is one. */
  projectName?: string;
  /** The hunks of the diff (`base` = the left side, `theirs` = the right side: the shadow tip or, with `left: 'head'`, the trial-merge result); `[]` for `binary: true`. */
  hunks: ShadowFileDiffHunk[];
  /** The shadow id and the tip SHA the preview was computed on. */
  shadow: { id: string; tipSha: string };
  /** The HEAD SHA the preview was computed on. */
  head: { sha: string };
}

// --- v0.1.13: Acceptance Criteria ---

/**
 * 0.2.80 — what is left here after `ac` moved into the `c4s-plugin-ac` envelope.
 *
 * `Ac`, `AcKind`, `AcStatus`, `AcCreateInput`, `AcUpdateInput`, `AcListQuery`
 * and `AcDeleteResult` went with the type: they describe the envelope's own
 * transport and record shapes, and the host has no caller for any of them.
 *
 * These two stay, because they are not `ac`'s shapes — they are M19's. Rules
 * 9-11 of `check_consistency` are AC rules by definition and remain in the core
 * (see `discovery/ops/ac-rules.ts`), so the vocabulary those rules report in has
 * to remain reachable from the core too. The envelope re-declares nothing: it
 * reads `verifies[]` off its own schema.
 */
export interface AcVerifyRef {
  type: string;
  slug: string;
}

export interface AcBrokenVerify extends AcVerifyRef {
  reason: 'missing' | 'inactive' | 'unknown';
}

// --- M06: Section Index ---

export interface SectionIndexEntry {
  id: number;
  anchor: string;
  /** 0.1.96: which root the section's page lives in. */
  rootId: string;
  pagePath: string;
  headingSlug: string;
  headingLevel: number;
  headingText: string;
  contentHash: string;
  /**
   * 0.2.46 — a PREVIEW of `section_index.body`, capped at
   * `SECTION_CONTENT_SNIPPET_CHARS`. Never the full section content: the index
   * materializes the body, but no generic operation emits it. Reach for a read
   * of a single section when the whole thing is wanted.
   *
   * Not a verbatim prefix of the column: the anchor comments that sit above
   * nested headings are stripped and the surrounding whitespace trimmed first,
   * so the preview opens on the section's first words rather than on the blank
   * line that always follows a heading. See `sectionSnippet`.
   */
  contentSnippet: string;
  lineStart: number;
  lineEnd: number;
  paragraphCount: number;
  createdAt: string;
  updatedAt: string;
}

// --- M05: Agent Runtime ---

/**
 * Every value `chat_message.role` accepts. The column carries no SQL CHECK, so
 * this list IS the constraint — checked at write time by `ChatService.addMessage`.
 */
export const CHAT_ROLES = [
  'user',
  'assistant',
  'tool_use',
  'tool_result',
  'user_input_request',
  'user_input_response',
  /**
   * C21: a runtime warning from the adapter (degraded FS sandbox, ignored
   * execute params). Content is `{ "message": "…" }`, status always 'complete'
   * — a point event with no streaming phase.
   */
  'warning',
] as const;

export type ChatRole = (typeof CHAT_ROLES)[number];

export const isChatRole = (value: unknown): value is ChatRole =>
  (CHAT_ROLES as readonly unknown[]).includes(value);

/**
 * M21 generic context discriminator. 'chat' = default (overlay UI, the full MCP
 * surface). 0.2.53: "full toolset" is no longer the right word for its BUILT-IN
 * half — with `agent.disableDirectFilesystemAccess` on (the default) a chat
 * thread runs with no file or shell built-ins at all, and work outside the
 * specification requires unchecking that flag first.
 * 2.1.151 'codebase_chat' = the conversation with the code of a Codebase project
 * (M74 `t6h0l0p3`): its default and consultation value; replaces the retired
 * value 'brief' — a thread with a brief is a `codebase_chat` thread with
 * `brief_path` set (optional), pointing to a file in the `briefs` root.
 * M23 'patch' = patch resolution thread — applies a patch's findings to the
 * spec. Full spec-editing toolset; patch_path points to a file in the
 * `patches` root; the patch content is injected into the system prompt.
 * 0.1.79 'ask' = read-only peer-consult thread. Forced plan-mode every turn
 * (the 'file-write' + 'shell' deny-groups); answers without ever mutating its own spec. No
 * brief_path/patch_path; created via POST /api/threads with context_type='ask'.
 * 2.1.176 'pages_reader' replaces the retired value 'ask', without an alias
 * (M44 `3f5ej79s`, owner M02); existing 'ask' threads are migrated (M05 `xk9dznb0`).
 * 2.1.103 'brief_implementation' = a role thread of a brief implementation (M65
 * `pj3hrslu`): 2.1.115 — a role sub-thread of a run of the workflow
 * `brief-implementation`, pinned through `chat_thread.workflow_step_pin`;
 * exists only with the capability `code-write`.
 * 2.1.129 'workflow_editor' = the editor of a Workflow project's one workflow
 * description (M70 `spsrlmu3`): the default value of that project, exists only
 * with the capability `workflow`.
 */
export type ChatContextType =
  | 'chat'
  | 'codebase_chat'
  | 'patch'
  | 'pages_reader'
  | 'code_reader'
  | 'brief_implementation'
  | 'workflow_editor';

/**
 * M05 (`2wvhusb1`, database-table `chat-thread`, column `thread_kind`) — the
 * kind of a thread, set once at creation and never changed:
 * `agent` — a conversation with agent turns (also a banka and a workflow
 * sub-thread); `workflow` — the progress thread of a workflow run: no turns, no
 * context type (`context_type` NULL), no parent, no artifact paths, and a
 * `workflow_run_pin`. Validated in the application, no SQL CHECK; the column
 * defaults to `agent`.
 */
export const THREAD_KINDS = ['agent', 'workflow'] as const;
export type ThreadKind = (typeof THREAD_KINDS)[number];

/**
 * 2.1.89 (dto `chat-thread`, M53 `fpo8oq66`) — the plan-mode posture of the
 * thread's context-type value, from its registry row: `tracks` follows the
 * thread flag, `pinned` is forced regardless of it, `unavailable` — the value
 * does not know plan mode. The model-settings popover reads this, never the slug.
 */
export type ChatPlanPosture = 'tracks' | 'pinned' | 'unavailable';

export interface ChatThread {
  id: string;
  title: string | null;
  /**
   * M05 (dto `chat-thread`, `chat_thread.thread_kind`): `agent` — a conversation
   * with agent turns; `workflow` — the progress thread of a workflow run, without
   * turns. The client branches its shell on it before the context-type registry.
   * Built by `hydrateThread()`, so it rides the list projection and the detail.
   */
  kind: ThreadKind;
  lastSessionId: string | null;
  /**
   * M05 0.2.47: czy watek ma ZYWA TURE w chwili odczytu — doslownie
   * `activeAdapters.has(threadId)` po stronie serwera. Bez kolumny w bazie: liczone
   * per-request w `hydrateThread()`, wiec po restarcie serwera jest `false` dla kazdego
   * watku (spojnie z `finalizeAllStreamingRows()` na starcie i z `404` z live-join).
   *
   * To JEDYNY trigger auto-resume: klient na `true` tnie RESTORE nad biezaca tura i otwiera
   * live-join, na `false` renderuje pelna historie. Swiadomie strukturalne, a NIE wyliczane
   * z `messages[].status` — tura czysto tekstowa nie ma wiersza `status='streaming'` az do
   * granicy flusha, wiec stara heurystyka po cichu gubila cala te klase tur.
   */
  isLive: boolean;
  /** M05 0.1.61: turn-1 architecture snapshot (model + reasoning config). null until the
   *  thread has a session; controls hydrate from this when session-locked.
   *  0.2.8 (C15): plus the turn-1 FS path scope, also resume-immutable. Optional — threads
   *  created before 0.2.8 have a snapshot without those two fields. */
  initialArchitectureConfig: {
    model: string;
    architectureConfig: Record<string, unknown>;
    allowedPaths?: string[];
    disallowedPaths?: string[];
  } | null;
  currentTodoItems: TodoItem[] | null;
  /** The thread's plan-mode flag; always `false` in a `workflow` thread. */
  planMode: boolean;
  /**
   * 2.1.89: the posture of the value's row — see {@link ChatPlanPosture}. Built by `hydrateThread()`.
   * M05: `null` in a `workflow` thread, which has no context type.
   */
  planPosture: ChatPlanPosture | null;
  usage: UsageStats | null;
  contextSize: number | null;
  /**
   * 0.1.127: N:1 attach — path relative to the `plans` root, no FK. 2.2.8 (M36
   * `m36bind01`, the one vanish rule): a moved or deleted plan leaves this
   * reference in place; the UI shows the missing-artifact banner and nothing is
   * re-created at the old path. Rows carrying `plan_path` declare optional
   * anchoring, so the thread keeps turning without the plan.
   */
  planPath: string | null;
  hasSystemPrompt: boolean;
  contextType: ChatContextType;
  briefPath: string | null;
  /**
   * M23: FS path (relative to the `patches` root) — set iff contextType='patch'.
   * 2.2.8 (M36 `m36bind01`): the `patch` row declares REQUIRED anchoring, so
   * while this file is missing the reference stays, the UI shows the
   * missing-artifact banner and the thread takes no new turn (`ARTIFACT_MISSING`)
   * until the file is back.
   */
  patchPath: string | null;
  /**
   * M05 (`4paokjdg`, `6sj17ahs`): `chat_thread.parent_thread_id` — the parent
   * thread id, or `null` for a top-level thread. Set only in a workflow
   * sub-thread, the only kind of child thread (its parent is a `workflow`
   * thread); hidden, filtered out of every thread listing and counter. A
   * delegated thread has `null` here; its delegator rides `delegatedBy`. The
   * client leads the way back to the parent from it.
   */
  parentThreadId: string | null;
  /**
   * M05 (`ihs99qec`, `oxnbtn9p`): the delegation marker from
   * `chat_thread.delegated_by` — `<workspace>/<project>/<threadId>` of the
   * calling thread — or `null` when the thread is no delegated thread. Set in
   * every delegated thread, in this or another project; the client shows the
   * delegator from it. Always `null` in a `workflow` thread. Built by
   * `hydrateThread()`, so it rides the list and the detail projection.
   */
  delegatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * M05 (dto `chat-thread-meta`) — a row of `GET /api/threads` and the answer of
 * `POST /api/threads`. The spec's full row shape is: `id`, `title`, `kind`,
 * `parentThreadId`, `lastSessionId`, `initialArchitectureConfig`, `usage`,
 * `planMode`, `planPosture`, `planPath`, `briefPath`, `patchPath`, `isLive`,
 * `awaitingInput`, `hasUnread`, `createdAt`, `updatedAt`, `listedAt`,
 * `messageCount` — every one of them is declared here (the shared ones through
 * {@link ChatThread}, built by the same `hydrateThread()`). `briefPath` and
 * `patchPath` are part of the row contract: the paths of the thread's brief and
 * patch, `null` without one and always in a `workflow` thread.
 *
 * M05 (`vxt6l2bs`): `GET /api/threads` lists only top-level `agent` threads,
 * so in a list row `kind` is always `'agent'` and `parentThreadId` always
 * `null`; the `workflow` values of the fields below describe the shared
 * projection, not a list row.
 *
 * Deviation from the spec, recorded as a patch: the row still extends the whole
 * {@link ChatThread}, so it also carries `contextType`, `hasSystemPrompt` (read
 * by the list consumers — the overlay header, the system-prompt viewer, the
 * artifact threads panel), and `currentTodoItems`, `contextSize`, which the
 * shared `hydrateThread()` builds for both projections.
 */
export interface ChatThreadMeta extends ChatThread {
  /**
   * The thread has an agent question waiting for an answer in the pending-answer
   * registry. Implies `isLive`. `false` after a server restart, always `false`
   * in a `workflow` thread and in the `POST /api/threads` answer.
   */
  awaitingInput: boolean;
  /**
   * Unread: `chat_thread.last_settled_at` is set and later than
   * `chat_thread_read.last_read_at` (no read row = never read). A thread that
   * never settled is `false`; always `false` in the `POST /api/threads` answer.
   * Joined 1:1 by thread key, never aggregated over messages.
   */
  hasUnread: boolean;
  /**
   * M05 (`arz8g6uj`): ISO timestamp of the listing moment —
   * `chat_thread.last_settled_at`, or `createdAt` for a thread that never
   * settled. The sort key of the list (DESC) and of its date groups. A message,
   * a turn start, a title, plan-mode or plan change and a read do not move it;
   * `updatedAt` is not a sort key.
   */
  listedAt: string;
  /** Number of messages; always 0 in a `workflow` thread. */
  messageCount: number;
}

/**
 * M05 (dto `thread-read-state`) — the read state of a thread after it was read:
 * the answer of `POST /api/threads/:id/read` (in `{ data }`), mirroring the
 * `chat_thread_read` row after the write.
 */
export interface ThreadReadState {
  /** nanoid of the read thread (`chat_thread_read.thread_id`). */
  threadId: string;
  /** ISO timestamp of the read written by this call (`chat_thread_read.last_read_at`). */
  lastReadAt: string;
}

/**
 * 0.2.52: the shape `GET /api/threads/:id` actually returns — a thread plus the
 * four DETAIL-ONLY collections.
 *
 * None of the four passes through `hydrateThread()`; every one is attached in
 * the detail handler. The rule binds both ways. A list consumer must not reach
 * for them: `GET /api/threads` does not ship them and never queries their
 * tables. And none of them may be moved INTO `hydrateThread()`, because that
 * would subject them to the list projection's performance contract — one extra
 * query per listed row, for no reader.
 *
 * That is also why they live here rather than as required fields on
 * {@link ChatThread}: `ChatThreadMeta extends ChatThread`, so a required field
 * on the base would be a type-level claim the list projection cannot honour.
 * Declaring the detail shape separately states the same contract structurally.
 */
export interface ChatThreadDetail extends ChatThread {
  messages: ChatMessage[];
  subagentTasks: ChatSubagentTask[];
  /** Empty array when the thread never backgrounded a task. Sorted `created_at ASC`. */
  backgroundTasks: ChatBackgroundTask[];
  queuedMessages: QueuedMessage[];
}

export type ChatMessageStatus = 'streaming' | 'complete';

/**
 * M05 (`h7z5ejrq`, database-tables `chat-message`, `chat-queued-message`): where
 * a `user` row came from — `human` (a person's message or a caller's prompt) or
 * `dispatch` (a dispatch message, M05 `ibcgjj8y`). Rows of other roles are
 * always `human`. Validated in the application, no SQL CHECK.
 */
export const CHAT_MESSAGE_ORIGINS = ['human', 'dispatch'] as const;
export type ChatMessageOrigin = (typeof CHAT_MESSAGE_ORIGINS)[number];

export interface ChatMessage {
  id: number;
  threadId: string;
  role: ChatRole;
  content: string;
  toolName: string | null;
  toolId: string | null;
  subagentTaskId: string | null;
  planMode: boolean;
  status: ChatMessageStatus;
  usage: UsageStats | null;
  contextSize: number | null;
  createdAt: string;
  /**
   * M05 (`h7z5ejrq`): `chat_message.origin`. Always filled when read from the
   * store; optional only so hand-built rows need not carry it (absent ⇒ `human`).
   */
  origin?: ChatMessageOrigin;
}

/**
 * 0.2.109: `chat_subagent_task.status`, validated in the application (no CHECK).
 * `running` and `abandoned` are ours: `running` on `subagent_started`,
 * `abandoned` from the turn finalizer (a delegation that never got
 * `subagent_completed`). `completed` / `failed` come from `subagent_completed`.
 */
export const SUBAGENT_TASK_STATUSES = ['running', 'completed', 'failed', 'abandoned'] as const;
export type SubagentTaskStatus = (typeof SUBAGENT_TASK_STATUSES)[number];

export interface ChatSubagentTask {
  threadId: string;
  taskId: string;
  toolUseId: string | null;
  description: string;
  status: SubagentTaskStatus;
  summary: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * M05: an engine-backgrounded task (a `Bash run_in_background`, a `Monitor`
 * loop, a `workflow`) surfaced by agent-adapters 0.9.1's `background_task_*`
 * event family. **Never a subagent** — real spawned helper agents keep the
 * `subagent_*` family / {@link ChatSubagentTask}. `taskType` is passed through
 * by name ('shell' | 'monitor' | 'workflow' | future kinds).
 */
export interface ChatBackgroundTask {
  threadId: string;
  taskId: string;
  taskType: string;
  description: string;
  status: string;
  outputFile: string | null;
  summary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Annotation {
  id: string;
  text: string;
  comment: string;
  page: string;
  range?: { from: number; to: number };
}

// --- M05: chat message queue (composer stays unlocked during a live turn) ---

/**
 * A message waiting in a thread's queue. **Frozen wire contract** — the field
 * names must match `@inharness-ai/agent-chat`'s `QueuedMessage`, because the
 * client hydrates queue chips from them. Derived from a `chat_queued_message`
 * row: `id → String(id)`, `text = prompt`, `createdAt = created_at`.
 */
export interface QueuedMessage {
  /** `String(chat_queued_message.id)` — key for cancel/chip. */
  id: string;
  /** `chat_queued_message.prompt`; restored to the composer on abort/clear. */
  text: string;
  /** ISO timestamp of when the message was enqueued. */
  createdAt: string;
}

/** Body of `POST /api/chat/queue/:threadId` — same context as `POST /api/chat`. */
export interface QueueMessageRequest {
  prompt: string;
  annotations?: Annotation[];
  currentPage?: string | null;
}

/** Full queue snapshot after a mutation (enqueue/cancel) and carried by SSE `queue_updated`. */
export interface QueueSnapshotResponse {
  queued: QueuedMessage[];
}

/** Returned by `DELETE /api/chat/queue/:threadId` and attached to abort responses. */
export interface ClearedQueueResponse {
  clearedTexts: string[];
}

// --- M10: Plans (filesystem-backed as of 0.1.127 — see brief 0-1-126-to-0-1-127) ---

/**
 * 0.2.43 — `PlanAction` is GONE, and with it `insert_after_section`, `user_edit`
 * and `system_duplicate`.
 *
 * `update_plan` no longer takes a top-level action at all: a call names one of
 * three input variants, and the five SECTION actions it may carry inside
 * `edits[]` live with the engine that applies them (`PlanEditAction` in
 * `server/services/plan-write.ts`). `user_edit` went because the difference it
 * encoded — the editor's save versus an agent's write — is `changedBy`, not a
 * different kind of write; `system_duplicate` had no caller left.
 */
export type PlanChangedBy = 'agent' | 'user' | 'system';

/** Reserved frontmatter keys set at file-creation time, immutable from the claude4spec side. `title` and `applied` are mutable. */
export const PLAN_IMMUTABLE_FRONTMATTER_KEYS = ['type', 'created_at', 'created_by'] as const;

export interface PlanFrontmatter {
  type: 'plan';
  /** Required on create; `slug = slugify(title)` is derived once and then immutable — later title edits don't rename the file. */
  title: string;
  created_at: string;
  created_by: string;
  /**
   * 0.2.14 — "this plan has been applied to the specification". A DECLARATION,
   * not a computed fact: nothing verifies it against the spec's content or
   * version history. Written explicitly as `false` at create time; a plan
   * authored before 0.2.14 has no key at all and reads as `false` (no file
   * migration). Set to `true` only by the thread's agent through
   * `mark_plan_applied`; unset only by the user in the UI.
   */
  applied?: boolean;
  [key: string]: unknown;
}

export interface Plan {
  /** Path relative to the `plans` root, e.g. "add-dark-mode.md" (slug = slugify(title), immutable once created). */
  path: string;
  frontmatter: PlanFrontmatter;
  body: string;
  /** Full file content (frontmatter + body, byte-faithful) — mirrors Brief/Patch. */
  content: string;
  /** sha256 hex of the WHOLE file — used for optimistic concurrency. */
  hash: string;
  /**
   * 2.2.10 (spec-operation `get-plan`) — `Plan` is the WHOLE-file read
   * (`{ full: true }`): never windowed, never budgeted, so it has no
   * `truncated`. The `get_plan` read answers `PlanReadPayload` (services/plan.ts).
   */
  /** Derived from `file_version` (MAX(version) for this path under rootId='plans'), not a stored column. */
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Internal list-item shape for `PlanService.listPlans()` — like `BriefListItem`/
 * `PatchListItem` (pre-M36), this stays a service-internal type that
 * `routes/artifacts.ts`'s plan adapter maps to the generic `ArtifactListItem`
 * at the REST boundary (the bespoke `GET /api/plans` list route is gone —
 * superseded by `GET /api/artifacts/plan`).
 */
export interface PlanListItem {
  path: string;
  title: string | null;
  /** `frontmatter.applied === true` — a plan with no `applied` key is `false`. */
  applied: boolean;
  threadCount: number;
  lastThreadId: string | null;
  updatedAt: string;
  frontmatter: PlanFrontmatter;
  hash: string;
}

/**
 * 0.1.139 M36: one row of `GET /api/artifacts/:kind/:path/threads` — the
 * generic listing that replaced the per-kind `BriefThreadSummary` (brief/patch)
 * and `PlanThreadItem` (plan) projections.
 *
 * The set a caller gets back can be heterogeneous — a plan binds by `attach`,
 * so any thread kind may reference it, with or without plan mode — hence
 * `contextType`/`planMode` travel with every row rather than being implied by
 * the endpoint. `hasSystemPrompt` is a boolean precisely so the list never
 * drags `chat_thread.initial_system_prompt` (a blob) over the wire.
 */
export interface ArtifactThreadListItem {
  id: string;
  title: string | null;
  /** `chat_thread.context_type` — for a brief always `codebase_chat` (2.1.151), for a plan heterogeneous. */
  contextType: string;
  planMode: boolean;
  messageCount: number;
  hasSystemPrompt: boolean;
  updatedAt: string;
  /** Freshest thread of the first page — backs the "open last thread" shortcut. */
  isLast?: boolean;
}


/** 0.2.98 — `POST /api/plans` body (`create_plan`). No `threadId`: the carrier thread is founded by the call. */
export interface PlanCreateRequest {
  /** Derives the plan slug once; immutable afterwards. A taken slug is PLAN_ALREADY_EXISTS. */
  title: string;
  /** The first version's full markdown. Blank after trim is INVALID_ARGUMENT. */
  content?: string;
}

/** 0.2.98 — `POST /api/plans` 201 response. */
export interface PlanResponse {
  /** Address of the new plan — what later operations take as `path`. */
  planPath: string;
  /** sha256 of the file written — `expectedHash` of the first edit. */
  hash: string;
  /** Threads referring to the plan; on creation exactly one, the carrier thread (top-level, no turn run). */
  threads: string[];
}

/**
 * 0.1.138: `POST /api/plans/:slug/execute` and its DTOs (`ExecutePlanRequest`,
 * `ExecutePlanNewSessionResponse`, `ExecutePlanContinueResponse` — here
 * `PlanExecuteMode`/`PlanExecuteResult`) are GONE. Running a plan is now
 * `POST /api/plans/:slug/create-thread` + a client-side composer draft, so the
 * only wire shape left is the create-thread pair below.
 */
export interface CreateThreadFromPlanRequest {
  initialMessage?: string;
}

export interface CreateThreadFromPlanResponse {
  threadId: string;
}

export interface LastThreadForPlanResponse {
  threadId: string | null;
}

// --- M21: Briefs ---

export type BriefChangedBy = 'user' | 'agent' | 'filesystem';

/**
 * Reserved frontmatter keys agent cannot mutate via update_brief.
 *
 * 2.1.121 (M21 `4xwwuy3k`): three. `origin` is immutable AS A WHOLE — `spec`,
 * `from`, `to` and `roots` together; changing any of them, adding `origin` to a
 * brief from a conversation or removing it from a brief from a window is an
 * attempt to change an immutable field. The ends of the window no longer stand
 * beside `origin`, so `from_release` / `to_release` / `roots` left the list.
 */
export const BRIEF_IMMUTABLE_FRONTMATTER_KEYS = ['type', 'origin', 'generated_at'] as const;

/**
 * 2.1.121 (M21 `evyvs198`) — the origin of a brief: from which specification
 * and which window of its RELEASED releases the brief was written. A
 * description, not a condition. There is no current state of the specification
 * in any form: `to` always names a released release, and `null` stands on the
 * `from` side only.
 */
export interface BriefOrigin {
  /** The id of the specification project in the workspace registry. */
  spec: string;
  /** A released release name, or `null` = from the beginning of the specification. */
  from: string | null;
  /** A released release name; required in `origin`. */
  to: string;
  /** Page roots of that specification covered by the brief; absent or `[]` = all of them. */
  roots?: string[];
}

/**
 * 2.1.121 (M21 `m21fmtct`, code-snippet `brief-frontmatter-contract`) — three
 * immutable fields (`type`, optional `origin`, `generated_at`) and one mutable
 * (`implemented`). No `origin` = a brief from a conversation. Briefs written
 * before this release still carry `from_release` / `to_release` / `roots` (or
 * older `source` / `generator_version`); the index signature tolerates them,
 * nothing reads them.
 */
export interface BriefFrontmatter {
  type: 'brief';
  /** Absent = a brief from a conversation. Immutable as a whole. */
  origin?: BriefOrigin;
  generated_at: string;
  /** Default `false`; set only by the `mark_brief_implemented` operation. */
  implemented?: boolean;
  [key: string]: unknown;
}

export interface Brief {
  /** Path relative to the `briefs` root, e.g. "v0-3-to-v0-4.md". */
  path: string;
  frontmatter: BriefFrontmatter;
  body: string;
  /** Full file content (frontmatter + body, byte-faithful). */
  content: string;
  /**
   * sha256 hex of the WHOLE file — used for optimistic concurrency.
   *
   * Not of `content` when `content` is a window: `expectedHash` is compared
   * against the file on disk, so a window's hash would fail every write made
   * with it, and the value itself would not say which of the two it is.
   */
  hash: string;
  /**
   * 0.2.40 — present IFF `content` was cut by the response budget. `body` and
   * `content` are then a prefix of what was asked for, and `truncationHint`
   * says how to read the rest.
   */
  truncated?: true;
  /** How to fetch what is missing — always a `range` window, the only way a brief resumes. */
  truncationHint?: string;
}

/**
 * 2.1.121 (`brief-create-request`) — the origin of a brief, as a create request
 * carries it. Written verbatim to the immutable `origin` frontmatter as
 * `{ spec, from, to, roots? }`.
 */
export interface BriefCreateOrigin {
  /** The declared specification project, from the workspace registry. */
  specProjectId: string;
  /** A released release, or `null` = from the beginning of the specification. */
  fromReleaseName: string | null;
  /** A released release — the end of the window; required. */
  toReleaseName: string;
  /** Page roots of that specification; omitted or `[]` = all of them. */
  roots?: string[];
}

/**
 * 2.1.121 — the origin of a brief is OPTIONAL and descriptive only: `origin`
 * given = a brief from a release window of the named specification, omitted =
 * a brief from a conversation. The payload knows no current state of the
 * specification: `origin.toReleaseName` is required, and only
 * `origin.fromReleaseName` may be `null`.
 */
export interface BriefCreateRequest {
  /** Omitted = a brief from a conversation, with no window to validate. */
  origin?: BriefCreateOrigin;
  /**
   * 0.2.94: the brief's full body, written VERBATIM — `createBrief` adds nothing
   * but the frontmatter. Orthogonal to the window: a caller who has already read
   * the code and the specification supplies the text here and no agent turn is
   * run. Omitted ⇒ a file with the generated heading only, whose body a
   * `context_type='brief'` turn fills in later. Empty after trim ⇒ `VALIDATION`,
   * and the file is not created.
   */
  content?: string;
  /** Forwarded to the initial thread's first message — never to the frontmatter. */
  additionalPrompt?: string;
  /** Appended to the generated file name; settles a slug collision. */
  suffix?: string;
}

/**
 * Odpowiedz `POST /api/briefs` — pelny detal briefu plus jego watki. Nie ma
 * osobnego pola na id watku zalozonego razem z plikiem: ten watek jest
 * top-level, wiec konsument bierze `threads[0].id`.
 */
export interface BriefResponse extends Brief {
  threads: ArtifactThreadListItem[];
}

// --- M23: Patches ---

/** Why a coding agent filed the patch (frontmatter `patch_kind`). */
export type PatchKind = 'drift' | 'missing' | 'incorrect' | 'clarification';

/**
 * Reserved frontmatter keys — set by the terminal agent that authored the
 * patch, immutable from the claude4spec side. Only `applied` is mutable.
 */
export const PATCH_IMMUTABLE_FRONTMATTER_KEYS = [
  'type',
  // 2.1.121 (M23 `m23fmt01`): `release` replaces `brief`.
  'release',
  'patch_kind',
  'created_at',
  'created_by',
] as const;

export interface PatchFrontmatter {
  type: 'patch';
  /**
   * 2.1.121 (M23 `m23fmt01`, `m23rel01`) — the NAME of the release of this
   * specification the deviation was filed against. Absent (a legacy patch with
   * a `brief` field) or naming a release the project does not have ⇒ the patch's
   * release is unknown. No fallback by file-name prefix.
   */
  release?: string;
  patch_kind: PatchKind;
  created_at: string;
  created_by: string;
  /**
   * 0.2.14 — replaces the `status: awaiting | completed` enum with the same
   * boolean the plan carries: "is the deviation this patch describes already
   * applied to the specification". Absent reads as `false`.
   *
   * A legacy `status` key is an UNKNOWN field from here on: ignored on read
   * (even `status: completed` reads as `applied: false`) but left in the file
   * by gray-matter pass-through. Files on disk are not migrated.
   */
  applied?: boolean;
  /**
   * 2.2.47 (M23 `m23fmt01`, brief §1.1–§1.2) — what happened to the deviation:
   * `pending` | `applied` | `rejected` (default `pending`); `applied` above is
   * its derived predecessor. Reads return the RESOLVED value (a disagreeing
   * `applied` wins, a value outside the domain counts as absent).
   */
  state?: 'pending' | 'applied' | 'rejected';
  /** 2.2.47 — the companion of `state: rejected`; ignored on read under any other state. */
  rejected_reason?: string;
  [key: string]: unknown;
}

// --- M36: chat artifacts (generic REST family for brief/patch, /api/artifacts/:kind/*) ---

/** `GET /api/artifacts/:kind/:path` detail envelope (`{ data: ArtifactResponse }`). */
export interface ArtifactResponse {
  path: string;
  /** Parsed YAML frontmatter — kind-specific fields (status/patch_kind/from_release/...) live here. */
  frontmatter: Record<string, unknown>;
  body: string;
  /**
   * Full file content (frontmatter + body, byte-faithful). 2.1.48: always the
   * whole file in the default (editor) projection; only `?view=operation` may
   * narrow it to a `range` window or cut it at the response budget.
   */
  content: string;
  /** sha256 hex of the WHOLE file — used for optimistic concurrency, unaffected by `range` and by the budget. */
  hash: string;
  /**
   * 0.2.40 — present IFF `content` was cut by the response budget, which only
   * `?view=operation` applies (2.1.48); the hint retries with `range` under the
   * same `view=operation`. Never present in the default projection.
   */
  truncated?: true;
  truncationHint?: string;
}

/**
 * 0.2.86 (M43 `echo-free`) — what `PUT .../content` and `PATCH .../frontmatter`
 * answer. The address, the timeline and the frontmatter as it now stands; never
 * the body or content the caller just sent. Read the detail route for those.
 */
export interface ArtifactWriteResponse {
  path: string;
  frontmatter: Record<string, unknown>;
  hash: string;
}

/**
 * `GET /api/artifacts/:kind` list item. No `name`/`title`/`threadCount` at the
 * list level — kind-specific data lives in `frontmatter` (`patch_kind`,
 * `brief`, `origin`); the client derives a display title from
 * `frontmatter.title` (brief) or the body's first heading (patch) rather than
 * the server bolting a synthesized field on. For a brief, the origin is the
 * optional `origin` object (2.1.121); its absence is a brief from a conversation.
 */
export interface ArtifactListItem {
  path: string;
  frontmatter: Record<string, unknown>;
  hash: string;
  updatedAt: string | null;
}

export interface ArtifactContentUpdateRequest {
  content: string;
  expectedHash: string;
}

/**
 * Partial map of fields mutable per the root kind's header contract
 * (`headerContractOf`, root-kinds.ts); no `expectedHash`. A key outside the
 * mutable fields (a predecessor included) is 400 IMMUTABLE_FIELD; a value outside
 * the field's domain or a companion-field violation is 400 INVALID_FIELD_VALUE.
 */
export interface ArtifactFrontmatterUpdateRequest {
  frontmatter: Record<string, unknown>;
}

/**
 * Payload of `POST /api/artifacts/:kind/:path/threads` — founds a NEW thread at
 * the artifact per its registry `binding` (anchor = required anchoring; attach =
 * optional binding; N threads → 1 artifact in both). 2.1.74.
 */
export interface ArtifactThreadCreateRequest {
  /** Optional thread name; absent → auto-title (as in M05). */
  name?: string;
}

/**
 * 2.1.161 (M66 `anmj4ion`, dto `workflow-run-row`) — one row of the
 * workspace's list of workflow runs (`GET /api/workspace/workflow-runs`): one
 * shape for a local run and for a Remote Run, which differ only in where the
 * run executes. The state is the engine's vocabulary; with `readError` the row
 * has no `state`.
 */
export interface WorkflowRunRow {
  /** Where the run executes; the host fields carry the names and source of `host` in `RemoteRunRow`. */
  where: { kind: 'local' } | { kind: 'remote'; hostId: string; label?: string; hostName?: string };
  /** The local run's id, or the Remote Run's runId. */
  id: string;
  /** Local: the project whose root holds the file. Remote: `artifact.projectId`, else the registry row's `projectId`. */
  projectId: string;
  /** The name of the run's project. */
  projectName: string;
  /** The Workflow project; absent for a Remote Run restored from a record without `task`. */
  workflowProject?: string;
  /** A draft run; local runs only. */
  draft?: boolean;
  /** The run's input (`kind` = artifact kind key: `plans`, `briefs` or `patches`); absent for a Remote Run without an artifact. */
  input?: { kind: string; projectId: string; path: string };
  /**
   * `running | waiting | interrupted | done | deferred | not-started` — local: the derived state; remote
   * `running`: `running`, `finished`: `handoff.runState` or else `done`; before
   * the engine starts (`queued`, `preparing`) or unknown: the state verbatim.
   * Absent with `readError`.
   */
  state?: string;
  /** The Remote Run's outcome; only a Remote Run in `finished`. */
  outcome?: string;
  /** Why the run ended: local from the run file, remote from `handoff.endReason`. */
  endReason?: string;
  /** The refusal of reading a Remote Run, as in `RemoteRunRow`. */
  readError?: { code: string; message: string };
  /**
   * When the run started (ISO); the list's order key. Local: the run file's
   * `createdAt`. Remote: the dispatch moment encoded in the `runId`, not the
   * registry row's `created_at` (for a row restored from the record that is the
   * moment of the restoration).
   */
  createdAt: string;
  /**
   * 2.2.8 — when the run finished (ISO). Local: the run file's `finishedAt`, so
   * only with `done` and the field in the file. Remote: `finishedAt` of
   * `RemoteRunRow`. Absent with `readError`.
   */
  finishedAt?: string;
  /** The run's workflow thread; only a local run with a thread on this machine, in its project's database. */
  threadId?: string;
  /**
   * 2.2.43 (M66 `hh5isgym`): a local run with a live start-queue entry — the
   * entries ahead and the entry's kind. Never on a Remote Run's row.
   */
  queuePosition?: WorkflowRunQueuePosition;
  /**
   * 2.2.43 (M66 `5mi1wft5`): a local run whose last queue entry is the trace of
   * an exit without start. Never on a Remote Run's row.
   */
  queueExit?: WorkflowRunQueueExitTrace;
}
