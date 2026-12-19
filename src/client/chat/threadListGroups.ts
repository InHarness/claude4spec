import type { ChatThreadMeta } from '../../shared/entities.js';
import { parseServerTime } from '../lib/server-time.js';
import { parseDelegationMarker } from './DelegatedBy.js';
import { isCurrentProject } from './projectRoutes.js';

export type ThreadArtifactKind = 'patch' | 'brief' | 'plan';

export interface ThreadArtifact {
  kind: ThreadArtifactKind;
  path: string;
}

/**
 * M53 (`afokek5k` „Grupa artefaktu”): the artifact of a row — `patchPath`,
 * else `briefPath`, else `planPath`. The order runs from the artifact that
 * sets the thread's context to the one that only binds to it: the patch
 * anchors the thread, the brief binds with the `codebase_chat` context, the
 * plan binds to a thread of any context.
 */
export function threadArtifact(t: Pick<ChatThreadMeta, 'patchPath' | 'briefPath' | 'planPath'>): ThreadArtifact | null {
  if (t.patchPath) return { kind: 'patch', path: t.patchPath };
  if (t.briefPath) return { kind: 'brief', path: t.briefPath };
  if (t.planPath) return { kind: 'plan', path: t.planPath };
  return null;
}

/** Key of the group „No plan”: rows without an artifact. */
export const NO_PLAN_GROUP_KEY = 'none';

/** The group key of an artifact: kind and path, so one path of two kinds stays apart. */
export function artifactGroupKey(artifact: ThreadArtifact | null): string {
  return artifact ? `${artifact.kind}:${artifact.path}` : NO_PLAN_GROUP_KEY;
}

/** One row of the list, as it stands in its group. */
export interface ThreadListRowEntry {
  thread: ChatThreadMeta;
  /**
   * `true` for a delegated row standing under its caller, one level deeper
   * (M53 `5i204gx8`). Such a row does not carry the delegator label.
   */
  nested: boolean;
  /**
   * The row's artifact when the row does not stand in that artifact's group —
   * in practice a delegated row under a caller of another group (M53
   * `d9gykwf8`); its file name is shown muted. `null` otherwise.
   */
  foreignArtifact: ThreadArtifact | null;
}

/**
 * A family: a top-level row and the delegated rows standing under it, by
 * `listedAt` descending. A top-level row without delegated rows is a family
 * of one.
 */
export interface ThreadListFamily {
  caller: ThreadListRowEntry;
  delegated: ThreadListRowEntry[];
}

/** One artifact group (or „No plan”) with its families, in list order. */
export interface ThreadListGroup {
  /** `artifactGroupKey` of the group's artifact. */
  key: string;
  /** `null` = the group „No plan”. */
  artifact: ThreadArtifact | null;
  /** Rows of the group, nested delegated rows included. */
  count: number;
  families: ThreadListFamily[];
}

export interface GroupThreadListOptions {
  /** Whether a project id of a `delegatedBy` marker names the current project. */
  isLocalProject?: (project: string) => boolean;
}

const listedMs = (t: ChatThreadMeta): number => parseServerTime(t.listedAt) ?? Number.NEGATIVE_INFINITY;

/**
 * Rows of every loaded page as one list: deduplicated by `id` (first
 * occurrence wins — a thread moving to the top shifts the offsets), child
 * threads dropped (the list route returns none), then ordered by `listedAt`
 * descending (M53 `oyurq3w7`, M05 `arz8g6uj`). The sort is stable, so rows
 * with an equal or unreadable stamp keep the server's order. A working
 * thread keeps its place: its `listedAt` moves only when its turn rests.
 */
export function orderThreadRows(rows: ReadonlyArray<ChatThreadMeta>): ChatThreadMeta[] {
  const seen = new Set<string>();
  const unique: ChatThreadMeta[] = [];
  for (const t of rows) {
    if (t.parentThreadId != null || seen.has(t.id)) continue;
    seen.add(t.id);
    unique.push(t);
  }
  return unique
    .map((t, i) => ({ t, i, ms: listedMs(t) }))
    .sort((a, b) => (a.ms === b.ms ? a.i - b.i : b.ms > a.ms ? 1 : -1))
    .map((x) => x.t);
}

/**
 * M53 (`rnubecji` „Kolejność i grupy”): the conversations list as artifact
 * groups of families.
 *
 * - Every top-level row stands in the group of its artifact, also as the only
 *   row of it; rows without one stand in „No plan” (`afokek5k`).
 * - A delegated row whose caller — the thread named by its `delegatedBy`
 *   address in the current project — is on the list stands under the caller,
 *   in the caller's group, also with another artifact (`5i204gx8`). A
 *   delegated row with no caller on the list is a top-level row of its own
 *   artifact's group. Nesting is one level deep: a caller that itself stands
 *   under another row does not take delegated rows under it.
 * - A family stands at the place of its newest member, and a group at the
 *   place of its newest row (`q0yssmvc`). Rows of all loaded pages are grouped
 *   as one list, so a group spread over pages has one sub-header, and a caller
 *   from a newly loaded page takes its delegated row under it.
 */
export function groupThreadList(
  rows: ReadonlyArray<ChatThreadMeta>,
  options: GroupThreadListOptions = {},
): ThreadListGroup[] {
  const isLocal = options.isLocalProject ?? ((project: string) => isCurrentProject(project));
  const ordered = orderThreadRows(rows);
  const index = new Map<string, number>();
  ordered.forEach((t, i) => index.set(t.id, i));
  const byId = new Map(ordered.map((t) => [t.id, t] as const));

  // The caller on the list of each row, if any.
  const callerOf = (t: ChatThreadMeta): ChatThreadMeta | null => {
    const address = parseDelegationMarker(t.delegatedBy);
    if (!address || !isLocal(address.project) || address.threadId === t.id) return null;
    return byId.get(address.threadId) ?? null;
  };
  // A row nests under its caller unless the caller itself nests: one level
  // only. The caller's placement is decided first (memoized recursion over
  // `callerOf`), so in a chain top→mid→low→leaf `low` is top-level and takes
  // `leaf` under it. In a cycle the row reached again counts as top-level.
  const parentOf = new Map<string, ChatThreadMeta>();
  const decided = new Set<string>();
  const resolving = new Set<string>();
  const forcedTop = new Set<string>();
  const isNested = (t: ChatThreadMeta): boolean => {
    if (decided.has(t.id)) return parentOf.has(t.id);
    if (resolving.has(t.id)) {
      forcedTop.add(t.id);
      return false;
    }
    resolving.add(t.id);
    const caller = callerOf(t);
    const callerNested = caller ? isNested(caller) : true;
    if (caller && !callerNested && !forcedTop.has(t.id)) parentOf.set(t.id, caller);
    resolving.delete(t.id);
    decided.add(t.id);
    return parentOf.has(t.id);
  };
  for (const t of ordered) isNested(t);

  // Families keyed by the caller's id; position = index of the newest member.
  const families = new Map<string, { caller: ChatThreadMeta; delegated: ChatThreadMeta[]; pos: number }>();
  for (const t of ordered) {
    if (parentOf.has(t.id)) continue;
    families.set(t.id, { caller: t, delegated: [], pos: index.get(t.id)! });
  }
  for (const t of ordered) {
    const parent = parentOf.get(t.id);
    if (!parent) continue;
    const family = families.get(parent.id)!;
    family.delegated.push(t); // `ordered` is already by `listedAt` descending
    family.pos = Math.min(family.pos, index.get(t.id)!);
  }

  // Groups keyed by the caller's artifact; position = its newest family.
  const familyList = [...families.values()].sort((a, b) => a.pos - b.pos);
  const groups = new Map<string, { artifact: ThreadArtifact | null; families: typeof familyList; pos: number }>();
  for (const family of familyList) {
    const artifact = threadArtifact(family.caller);
    const key = artifactGroupKey(artifact);
    const group = groups.get(key);
    if (group) {
      group.families.push(family);
      group.pos = Math.min(group.pos, family.pos);
    } else groups.set(key, { artifact, families: [family], pos: family.pos });
  }

  return [...groups.entries()]
    .sort(([, a], [, b]) => a.pos - b.pos)
    .map(([key, group]) => {
      const entry = (thread: ChatThreadMeta, nested: boolean): ThreadListRowEntry => {
        const own = threadArtifact(thread);
        return { thread, nested, foreignArtifact: own && artifactGroupKey(own) !== key ? own : null };
      };
      return {
        key,
        artifact: group.artifact,
        count: group.families.reduce((n, f) => n + 1 + f.delegated.length, 0),
        families: group.families.map((f) => ({
          caller: entry(f.caller, false),
          delegated: f.delegated.map((t) => entry(t, true)),
        })),
      };
    });
}
