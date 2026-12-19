/**
 * M36 — chat artifacts, derived from the subject registry (L24).
 *
 * 2.2.8 (M36 `u2lce1e8`, `m36csch1`, brief §6): there is no artifact registry.
 * Every subject with a root and `artifact: yes` — today `plans`, `briefs` and
 * `patches` — gets the same artifact behaviour from M36, with no per-kind
 * value: one pin mode (every pin adds a new thread), one rule for a vanished
 * file, the read family and the execution flag. Directory, header contract,
 * `frontmatter.type`, release participation, git policy and the reactions stand
 * in the root-kind declaration of the subject's owner (`shared/root-kinds.ts`).
 *
 * What is left per subject is exactly the consumer section of M10, M21 and M23
 * (`m36csch1`): the SUBJECT, its `chat_thread` COLUMN and the cross-link to this
 * module — here in code form as {@link ChatArtifactDescriptor}: subject, column
 * and the root kind (= the subject's root).
 *
 * `ArtifactKind` (`brief` | `patch` | `plan`) — the singular of the subject —
 * stays the vocabulary of the REST family (`/api/artifacts/:kind`) and of chat
 * contexts; {@link ARTIFACT_ROOT_KIND} maps it onto the root kind.
 */

import { headerContractOf, type HeaderContract } from '../../shared/root-kinds.js';
import { OWNER_THREAD_ISOLATION } from '../operations/addressing.js';
import { hostSubjectRegistry, type SubjectRegistry } from '../project-types/capabilities.js';
import type { ArtifactThreadColumn } from './chat.js';

export type ArtifactKind = 'brief' | 'patch' | 'plan';
/** A subject with `artifact: yes` — its id equals its root kind (L24 `3xqatxtd`). */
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
 * The `chat_thread` column of each artifact subject — the column of the
 * consumer section (M10 `m10art36`, M21 `m21art36`, M23 `m23art36`).
 */
const THREAD_COLUMN_OF_SUBJECT: Readonly<Record<ArtifactRootKind, ArtifactThreadColumn>> = {
  briefs: 'brief_path',
  patches: 'patch_path',
  plans: 'plan_path',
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

/**
 * The per-subject artifact descriptor — the code form of the consumer section
 * „subject + chat_thread column + cross-link" (M36 `m36csch1`). It holds
 * nothing else: no pin mode, no context type, no vanish policy — those are one
 * for every subject (`m36bind01`) or come from the context-type row's cells.
 */
export interface ChatArtifactDescriptor {
  /** The subject id with `artifact: yes` (`plans` / `briefs` / `patches`). */
  subject: ArtifactRootKind;
  /** The subject's reference column on `chat_thread` (nullable). */
  threadColumn: ArtifactThreadColumn;
  /** The subject's root kind (= the subject's root). */
  rootKind: ArtifactRootKind;
}

function isArtifactRootKind(id: string): id is ArtifactRootKind {
  return Object.prototype.hasOwnProperty.call(THREAD_COLUMN_OF_SUBJECT, id);
}

/**
 * The artifact descriptors of a subject registry: one per subject with
 * `artifact: yes`, in registration order. A subject with `artifact: yes` this
 * module has no `chat_thread` column for fails fast.
 */
export function chatArtifactDescriptors(subjects: SubjectRegistry = hostSubjectRegistry()): ChatArtifactDescriptor[] {
  return subjects.artifacts().map((id) => {
    const entry = subjects.get(id);
    if (!isArtifactRootKind(id) || !entry || entry.root === null) {
      throw new Error(`subject '${id}' has artifact: yes but no chat_thread column or root`);
    }
    return { subject: id, threadColumn: THREAD_COLUMN_OF_SUBJECT[id], rootKind: entry.root as ArtifactRootKind };
  });
}

/** The descriptor of an artifact kind (`brief` → subject `briefs`). */
export function chatArtifact(kind: ArtifactKind): ChatArtifactDescriptor {
  const subject = ARTIFACT_ROOT_KIND[kind];
  const descriptor = chatArtifactDescriptors().find((d) => d.subject === subject);
  if (!descriptor) throw new Error(`artifact kind '${kind}': subject '${subject}' has no artifact: yes`);
  return descriptor;
}

/**
 * M36 `ff7ootuy` — the artifact kinds present in a project: the singulars of
 * its subjects with `artifact: yes`, in subject-registration order. A project
 * without a subject has no artifact kind for it: no thread gets its column and
 * the `:kind` of `/api/artifacts/:kind/...` answers `404 UNKNOWN_ARTIFACT_KIND`.
 */
export function artifactKindsInProject(
  capabilities: { has(name: string): boolean },
  subjects: SubjectRegistry = hostSubjectRegistry(),
): ArtifactKind[] {
  return chatArtifactDescriptors(subjects)
    .filter((d) => capabilities.has(d.subject))
    .map((d) => ARTIFACT_KIND_OF_ROOT_KIND[d.subject]);
}

/** The artifact kind whose subject's `chat_thread` column is `column`. */
export function artifactKindOfThreadColumn(column: string): ArtifactKind {
  const descriptor = chatArtifactDescriptors().find((d) => d.threadColumn === column);
  if (!descriptor) throw new Error(`no artifact subject has the chat_thread column '${column}'`);
  return ARTIFACT_KIND_OF_ROOT_KIND[descriptor.subject];
}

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

/**
 * 2.1.13 (m36bind01, jg79a7q4) — the pin SUPPLIES the address; it does not
 * shape the parameter.
 *
 * The subject's `chat_thread` column says which artifact is pinned to the
 * thread — i.e. where the `internal` rendering takes its address from — for
 * every subject with `artifact: yes`, from one source. Whether the operation's
 * addressing parameter is required, optional or absent in a channel is NOT
 * decided here: that is M43's `explicit-addressing` rule, including its
 * isolation exception, switched on by the owner of the kind
 * (`operations/addressing.ts`).
 */
export interface ThreadArtifactPointers {
  briefPath: string | null;
  patchPath: string | null;
  planPath: string | null;
}

/** The subject's `chat_thread` column → the field of a loaded thread that holds it. */
const THREAD_FIELD_OF_COLUMN: Readonly<Record<ArtifactThreadColumn, keyof ThreadArtifactPointers>> = {
  brief_path: 'briefPath',
  patch_path: 'patchPath',
  plan_path: 'planPath',
};

/** The address the pin supplies for this kind on this thread — `null` when nothing is pinned. */
export function bindingAddress(kind: ArtifactKind, thread: ThreadArtifactPointers): string | null {
  const field = THREAD_FIELD_OF_COLUMN[THREAD_COLUMN_OF_SUBJECT[ARTIFACT_ROOT_KIND[kind]]];
  const value = thread[field];
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * 0.2.40 — the positions of the artifact READ family; 2.1.193 (M36 `9p8nltkf`)
 * adds the fifth, thread isolation, so there are five. The family covers the
 * subjects with `artifact: yes`.
 *
 * The rule is not "every kind must have all five". It is that every kind must
 * DECLARE A VALUE for all five — and `'n/a — <reason>'` is a legal, sufficient
 * value. An asymmetry between kinds is a specification error when, and only
 * when, it is unwritten.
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
