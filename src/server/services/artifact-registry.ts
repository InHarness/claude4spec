/**
 * M36 — artifactRegistry: chat artifacts (briefs, patches, plans).
 *
 * 2.1.8: briefs, patches and plans are SYSTEM ROOTS of the root registry. Their
 * directory, frontmatter type and field contract, git policy and anchor
 * injection moved to the kind declaration (`src/shared/root-kinds.ts`). What is
 * left here is keyed by root kind and carries only the link to a chat thread:
 * `binding` and `danglingPolicy`. M36 mounts no source and defines no reaction.
 *
 * `ArtifactKind` (`brief` | `patch` | `plan`) stays the vocabulary of the REST
 * family (`/api/artifacts/:kind`) and of chat contexts; {@link ARTIFACT_ROOT_KIND}
 * maps it onto the root kind.
 */

import { headerContractOf, type HeaderContract } from '../../shared/root-kinds.js';
import { OWNER_THREAD_ISOLATION } from '../operations/addressing.js';

export type ArtifactKind = 'brief' | 'patch' | 'plan';
export type ArtifactRootKind = 'briefs' | 'patches' | 'plans';

export const ARTIFACT_ROOT_KIND: Readonly<Record<ArtifactKind, ArtifactRootKind>> = {
  brief: 'briefs',
  patch: 'patches',
  plan: 'plans',
};

export const ARTIFACT_KIND_OF_ROOT_KIND: Readonly<Record<ArtifactRootKind, ArtifactKind>> = {
  briefs: 'brief',
  patches: 'patch',
  plans: 'plan',
};

/**
 * The domain event the frontmatter projection broadcasts when an artifact's
 * frontmatter changes (the list views refetch on it). The file-level event is
 * the base `file:changed` every registry root emits.
 */
export const ARTIFACT_CHANGED_EVENT: Readonly<
  Record<ArtifactKind, 'briefs:changed' | 'patches:changed' | 'plans:changed'>
> = {
  brief: 'briefs:changed',
  patch: 'patches:changed',
  plan: 'plans:changed',
};

/** The id of the system root an artifact kind lives in (= its root kind). */
export function artifactRootId(kind: ArtifactKind): ArtifactRootKind {
  return ARTIFACT_ROOT_KIND[kind];
}

/** The header contract of an artifact kind — read from its root kind's file map. */
export function artifactHeaderContract(kind: ArtifactKind): HeaderContract {
  const contract = headerContractOf(ARTIFACT_ROOT_KIND[kind]);
  if (!contract) throw new Error(`root kind '${ARTIFACT_ROOT_KIND[kind]}' declares no header contract`);
  return contract;
}

export type ArtifactFrontmatterContract = Pick<HeaderContract, 'immutable' | 'mutable'>;

export interface ArtifactBinding {
  /**
   * anchor = each thread is anchored in one artifact, the binding is required and
   * set at create-time (patch); attach = the binding is optional (plan, and since
   * 2.1.151 brief). 2.1.74: in BOTH modes an artifact holds N threads — every
   * founding adds a new thread and leaves the earlier ones untouched.
   */
  mode: 'anchor' | 'attach';
  /** ChatContextType this kind's threads carry (chat-context.ts CONTEXT_TYPE_REGISTRY key). */
  contextType?: string;
  /** chat_thread column that stores the reference to this artifact's path. */
  threadColumn: string;
}

/**
 * 0.2.40 — the positions of the artifact READ family; 2.1.193 (M36 `9p8nltkf`)
 * adds the fifth, thread isolation, so there are five.
 *
 * The rule is not "every kind must have all five". It is that every kind must
 * DECLARE A VALUE for all five — and `'n/a — <reason>'` is a legal, sufficient
 * value. An asymmetry between kinds is a specification error when, and only
 * when, it is unwritten: a missing `search_briefs` that nobody recorded is
 * indistinguishable from one nobody noticed. Written down, it is a known gap
 * with a reason attached, which is a thing a plan can pick up.
 *
 * These strings are documentation with a test behind it (see the architecture
 * suite), not dispatch data. Nothing branches on them.
 */
export interface ArtifactReadFamily {
  /** Paginated listing, filtered by the execution flag of the root kind's header contract. */
  list: string;
  /**
   * `get_<kind>` with the artifact read contract (M36 `0htz88vj`): header
   * (frontmatter, hash, kind fields) + `range` × view — content, outline or
   * hits — with the `hash` version guard; the 7 contract parameters.
   */
  getWithReadContract: string;
  /** Content search; a hit's identity is `(rootId, path, line)`, with no anchor. */
  search: string;
  /**
   * `truncated` per item, `truncationHint` per envelope; degradation order
   * header → outline → windows/hits (M36 `wdrh3hm0`).
   */
  responseBudget: string;
  /**
   * 2.1.193 (M36 `9p8nltkf`, L3 `vdf5esgb`) — thread isolation: whether, in
   * `internal`, a thread reaches only the artifact bound to its work. The value
   * is declared by the module OWNING the kind and is derived from that
   * owner's declaration in `OWNER_THREAD_ISOLATION` (`operations/addressing.ts`),
   * so the family cannot disagree with the addressing rule.
   */
  threadIsolation: string;
}

/** The fifth position's value for a kind, derived from its owner's isolation declaration. */
function threadIsolationPosition(kind: ArtifactKind): string {
  const declaration = OWNER_THREAD_ISOLATION[kind];
  return typeof declaration === 'string' && declaration !== ''
    ? `tak — ${declaration}; in internal no read of this kind takes path or project`
    : 'nie — the owning module declares no thread isolation; the internal path parameter stays optional';
}

export interface ArtifactRegistryEntry {
  binding: ArtifactBinding;
  danglingPolicy: 'invariant-banner' | 'graceful-degrade';
}

export const artifactRegistry: Readonly<Record<ArtifactRootKind, ArtifactRegistryEntry>> = {
  briefs: {
    // 2.1.151 (M36 `m36bind01`, M21 `m21art36`, M74 `t6h0l0p3`): a brief binds
    // `attach` — a `codebase_chat` thread may carry `brief_path` (nullable) and gets
    // one on its first brief write; a deleted/moved brief leaves the thread a
    // `codebase_chat` conversation and the UI degrades gracefully.
    binding: { mode: 'attach', contextType: 'codebase_chat', threadColumn: 'brief_path' },
    danglingPolicy: 'graceful-degrade',
  },
  patches: {
    binding: { mode: 'anchor', contextType: 'patch', threadColumn: 'patch_path' },
    danglingPolicy: 'invariant-banner',
  },
  // 0.1.127: plan binds `attach` (optional binding — any context
  // carrying a plan_mode session) and degrades gracefully when its file is gone.
  plans: {
    binding: { mode: 'attach', threadColumn: 'plan_path' },
    danglingPolicy: 'graceful-degrade',
  },
};

/**
 * 2.1.121 (M36 `z89ez33c`, `ff7ootuy`) — M36 exists in every project type and
 * requires nothing; each registry entry is gated by the capability it really
 * uses. `plans` by `plans` (2.1.176, `ff7ootuy`), `patches` by `pages`, `briefs`
 * by `briefs`. An entry whose
 * capability the project lacks is absent: no thread gets its column, and the
 * `:kind` of the `/api/artifacts/:kind/...` family answers
 * `404 UNKNOWN_ARTIFACT_KIND` for it, like a kind outside the registry.
 */
export const ARTIFACT_ENTRY_REQUIRES: Readonly<Record<ArtifactRootKind, string>> = {
  plans: 'plans',
  patches: 'pages',
  briefs: 'briefs',
};

/** The artifact kinds present in a project with these capabilities, in registry order. */
export function artifactKindsFor(capabilities: { has(name: string): boolean }): ArtifactKind[] {
  return (Object.keys(artifactRegistry) as ArtifactRootKind[])
    .filter((rootKind) => capabilities.has(ARTIFACT_ENTRY_REQUIRES[rootKind]))
    .map((rootKind) => ARTIFACT_KIND_OF_ROOT_KIND[rootKind]);
}

/** The registry entry of an artifact kind (`brief` → `briefs`). */
export function artifactEntry(kind: ArtifactKind): ArtifactRegistryEntry {
  return artifactRegistry[ARTIFACT_ROOT_KIND[kind]];
}

/**
 * 2.1.13 (m36bind01, jg79a7q4) — the binding matrix SUPPLIES the address; it
 * does not shape the parameter.
 *
 * The `chat_thread` column says which artifact is pinned to the thread — i.e.
 * where the `internal` rendering takes its address from — for all three kinds,
 * from one source. Whether the operation's addressing parameter is required,
 * optional or absent in a channel is NOT decided here: that is M43's
 * `explicit-addressing` rule, including its isolation exception, switched on by
 * the owner of the kind (`operations/addressing.ts`).
 */
export interface ThreadArtifactPointers {
  briefPath: string | null;
  patchPath: string | null;
  planPath: string | null;
}

/** `binding.threadColumn` → the field of a loaded thread that holds it. */
const THREAD_FIELD_OF_COLUMN: Readonly<Record<string, keyof ThreadArtifactPointers>> = {
  brief_path: 'briefPath',
  patch_path: 'patchPath',
  plan_path: 'planPath',
};

/** The address the matrix supplies for this kind on this thread — `null` when nothing is pinned. */
export function bindingAddress(kind: ArtifactKind, thread: ThreadArtifactPointers): string | null {
  const field = THREAD_FIELD_OF_COLUMN[artifactEntry(kind).binding.threadColumn];
  if (!field) throw new Error(`artifact kind '${kind}' binds an unknown chat_thread column`);
  const value = thread[field];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Shared description of the artifact read contract (M36 0htz88vj) for get_<kind>. */
const READ_CONTRACT =
  'read contract (M36 0htz88vj): header (frontmatter, hash, kind fields) + range × view — content, outline (stat) or hits (query/regex) — ' +
  'with the hash version guard (CONTENT_CHANGED); 7 parameters range, stat, query, regex, limit, offset, hash; ' +
  'range always allowed in every view (an artifact has no section index)';

/** Shared response budget position: the degradation order (M36 wdrh3hm0). */
const RESPONSE_BUDGET =
  'truncated per item + truncationHint per envelope (M39 b7dg3xq2); degradation order (M36 wdrh3hm0): header, then outline, then windows or hits — ' +
  'later windows keep their range, lose their content and are marked truncated, none disappears; ' +
  'truncationHint carries ready arguments of the same read contract (range/offset) of the same operation';

/**
 * 0.2.40 / 2.1.193 / 2.2.10 — the five positions of the artifact read family, per kind. Documentation
 * with a test behind it; nothing branches on these strings.
 */
export const ARTIFACT_READ_FAMILY: Readonly<Record<ArtifactKind, ArtifactReadFamily>> = {
  brief: {
    list: 'list_briefs (internal — brief-tools, every codebase_chat thread; M39 window) + c4s list-briefs (cli) + GET /api/artifacts/brief (rest), filtered by frontmatter.implemented',
    getWithReadContract: `get_brief({ path?, range?, stat?, query?, regex?, limit?, offset?, hash? }) — ${READ_CONTRACT}`,
    search:
      'n/a — no search operation exists for briefs in any channel; a named GAP, not a decision. ' +
      'search_briefs and the mcp coverage of list_briefs are an open <todo> for a separate plan.',
    responseBudget: RESPONSE_BUDGET,
    threadIsolation: threadIsolationPosition('brief'),
  },
  patch: {
    list: 'GET /api/artifacts/patch (rest), filtered by frontmatter.applied',
    getWithReadContract:
      "get_patch({ range?, stat?, query?, regex?, limit?, offset?, hash? }) (internal — patch-tools, patch threads only, the thread's pinned patch, no path: M23 thread isolation) + GET /api/artifacts/patch/<path>?view=operation (rest) — " +
      READ_CONTRACT,
    search: 'n/a — no search operation exists for patches in any channel; same gap as brief.',
    responseBudget: RESPONSE_BUDGET,
    threadIsolation: threadIsolationPosition('patch'),
  },
  plan: {
    list: 'list_plans (internal — transagent-tools, top-level chat only; created_at asc, tie path, M39 window) + list_plans (mcp) + GET /api/artifacts/plan (rest), filtered by frontmatter.applied',
    getWithReadContract:
      "get_plan({ range?, stat?, query?, regex?, limit?, offset?, hash? }) (internal — the thread's pinned plan, no path: M10 thread isolation) + get_plan({ path, range?, stat?, query?, regex?, limit?, offset?, hash? }) (mcp) + GET /api/artifacts/plan/<path>?view=operation (rest) — " +
      READ_CONTRACT,
    search: 'n/a — no search operation exists for plans in any channel; same gap as brief.',
    responseBudget: RESPONSE_BUDGET,
    threadIsolation: threadIsolationPosition('plan'),
  },
};
