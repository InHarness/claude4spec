/**
 * 2.1.99 — M22 «Projekt źródłowy specyfikacji» (`r1fh1q44`, read table `8tvwx2ry`).
 *
 * The source project of the specification is the project the module renders
 * skills for: the current project, or — in a code project — one of the
 * projects toward which the code project's access relation allows reading
 * releases. Which one is decided only by the capability read table:
 *
 *  - the subject `sources` in the current project (2.2.8): the source is the
 *    target of the FIRST entry of the current project's `access` relation, in
 *    the relation's append order (M77 `m5rt1n64`), whose `allow` holds
 *    `releases:read` (the cell alone — not the whole `#spec-projects` package)
 *    and whose status (M64 `d6q5w2hz`, the shared chain of
 *    `access/entry-status.ts`) is neither `not-in-workspace` nor `no-releases`.
 *    The `"*"` entry gives access but never designates a source: the choice
 *    reads only the entries of concrete targets. Without such an entry there
 *    is none;
 *  - without `sources`: the source is the current project. 2.2.26 (M22
 *    `1mr6c6fq`): the module requires `pages | sources`, so without `sources`
 *    the current project always has `pages` — there is no "no `pages`" branch.
 *
 * The module consumes the status alone — its conditions belong to M64 and are
 * computed by the shared chain, never re-derived here. The render reads no
 * content of the specification, only its identity and capabilities, so neither
 * the build state nor the machine's consent blocks it. No source project → no
 * context → an empty set.
 */
import type { CodeSpecProjectRow, CodeSpecProjectStatus } from '../../shared/code-spec-projects.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { PAGES_SUBJECT, SOURCES_SUBJECT } from '../../shared/subjects.js';
import { accessEntryRows, type ListCodeSpecProjectsInput } from '../code-spec-projects/list-code-spec-projects.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { readConfig } from '../config.js';
import { readPeerConfigSummary } from '../workspace/peer-config.js';
import type { ProjectBuildState } from '../workspace/context-cache.js';
import type { WorkspaceRegistry } from '../workspace/registry.js';
import type { WorkspaceRecord } from '../workspace/types.js';

/** The source project's identity and capabilities — what the render context is built from. */
export interface SourceProject {
  /** Registry id — `--project <id>` of every rendered command. */
  id: string;
  /** Display name — the source-project note of the settings element. */
  name: string;
  /** The source project's capability set — decides the texts (2.1.121: the set follows the current project's `briefs`). */
  capabilities: ReadonlySet<string>;
}

/** The statuses that disqualify an entry as the source (M22 `8tvwx2ry`, 2.1.121). */
const NOT_A_SOURCE: ReadonlySet<CodeSpecProjectStatus> = new Set(['not-in-workspace', 'no-releases']);

/** 2.2.8 (M22 `8tvwx2ry`): the cell whose entry may designate the source project. */
export const SOURCE_PROJECT_CELL = 'releases:read';

export interface ResolveSourceProjectInput {
  /** The current project — its registry id (`null` when not registered), name and capabilities. */
  current: { id: string | null; name: string; capabilities: ReadonlySet<string> };
  /**
   * 2.2.8: the concrete targets of the current project's `access` entries whose
   * `allow` holds `releases:read`, with their statuses, in append order
   * ({@link listSourceCandidates}), read at this call. Read only when the
   * current project has the subject `sources`.
   */
  specProjects: () => readonly CodeSpecProjectRow[];
  /** M57: the capability set of the type a record copy names; `null` for a type this version does not know. */
  capabilitiesOfCopy: (copyType: string | undefined) => ReadonlySet<string> | null;
  /** The display name of a workspace project that is not ready (its `config.json` name); `null` when unreadable. */
  nameOf: (projectId: string) => string | null;
}

/**
 * ASSUMPTION:dev-9901 — an entry whose record copy names a type this version
 * does not know (status `failed` by M64's rule) is the source like any other
 * failed entry, but its capabilities are unknown: it is rendered as a bare
 * specification (`pages` only — `c4s-spec-reader` and `c4s-refactor`, with no
 * entity reads and no Path 2), never with capabilities it may not have.
 */
const UNKNOWN_TYPE_CAPABILITIES: ReadonlySet<string> = projectCapabilitySet([PAGES_SUBJECT]);

export function resolveSourceProject(input: ResolveSourceProjectInput): SourceProject | null {
  const { current } = input;
  if (current.capabilities.has(SOURCES_SUBJECT)) {
    const entry = input.specProjects().find((row) => !NOT_A_SOURCE.has(row.status));
    if (!entry) return null;
    return {
      id: entry.id,
      name: entry.name ?? input.nameOf(entry.id) ?? entry.id,
      capabilities: input.capabilitiesOfCopy(entry.projectType ?? undefined) ?? UNKNOWN_TYPE_CAPABILITIES,
    };
  }
  // Without `sources` the module is mounted only with `pages` (M22 `1mr6c6fq`):
  // the current project is the source. An unregistered project has no id to name.
  if (current.id === null) return null;
  return { id: current.id, name: current.name, capabilities: current.capabilities };
}

/**
 * 2.2.8 (M22 `8tvwx2ry`, M64 `d6q5w2hz`): the candidates for the source
 * project — every concrete target of `access` whose entry allows
 * `releases:read` alone, in the relation's append order, each with its status
 * from the shared chain; the rows are M64's own ({@link accessEntryRows}).
 */
export function listSourceCandidates(input: ListCodeSpecProjectsInput): CodeSpecProjectRow[] {
  return accessEntryRows(input, [SOURCE_PROJECT_CELL]);
}

export interface SourceProjectResolverDeps {
  registry: Pick<WorkspaceRegistry, 'getProject' | 'getWorkspace'>;
  workspace: WorkspaceRecord;
  /** The current project's registry id and directory. */
  projectId: string;
  cwd: string;
  /** The current project's capability set (fixed for the context's life). */
  capabilities: ReadonlySet<string>;
  /** The workspace's project states (M31 `readStates`); absent = none known (every entry `building`). */
  states?: () => ReadonlyMap<string, ProjectBuildState>;
  /** The name of a READY project from its context; absent = none. */
  readyName?: (projectId: string) => string | null;
  /**
   * 2.1.121 (M64 `nom564wa`): the number of releases of a READY project from its
   * context, without waiting — the condition of `no-releases`, which disqualifies
   * an entry as the source. Absent = not known for any project (a ready entry
   * then reads as `no-releases`).
   */
  readyReleaseCount?: (projectId: string) => number | null;
}

/**
 * 2.1.99 — the server's resolver of the source project, read per request
 * from every source as it stands: the current project's record and
 * `config.json` name, and — with the subject `sources` — the `releases:read`
 * entries of its `access` relation (config read per call, the composition, the
 * states), the type registry for the entry's capabilities (M57 `y7od19e7`, from
 * the copy in the record — no project opened) and the entry's name (ready
 * context, else its `config.json` through the sanctioned peer read).
 */
export function sourceProjectResolver(deps: SourceProjectResolverDeps): () => SourceProject | null {
  const types = hostProjectTypeRegistry();
  const capabilitiesOfCopy = (copy: string | undefined) => types.capabilitiesOfCopy(copy);
  const readyName = deps.readyName ?? (() => null);
  return () =>
    resolveSourceProject({
      current: {
        id: deps.registry.getProject(deps.workspace, deps.projectId)?.id ?? null,
        name: readPeerConfigSummary(deps.cwd).name ?? deps.projectId,
        capabilities: deps.capabilities,
      },
      specProjects: () =>
        listSourceCandidates({
          currentProjectId: deps.projectId,
          access: readConfig(deps.cwd).access,
          workspaceProjects: deps.registry.getWorkspace(deps.workspace.name)?.projects ?? [],
          states: deps.states?.() ?? new Map(),
          readyName,
          ...(deps.readyReleaseCount ? { readyReleaseCount: deps.readyReleaseCount } : {}),
          capabilitiesOfCopy,
        }),
      capabilitiesOfCopy,
      nameOf: (id) => {
        const peer = deps.registry.getProject(deps.workspace, id);
        return peer ? (readPeerConfigSummary(peer.cwd).name ?? null) : null;
      },
    });
}
