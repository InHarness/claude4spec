/**
 * 2.1.99 — M22 «Projekt źródłowy specyfikacji» (`r1fh1q44`, read table `8tvwx2ry`).
 *
 * The source project of the specification is the project the module renders
 * skills for: the current project, or — in a code project — one of the
 * specifications assigned to it. Which one is decided only by the capability
 * read table:
 *
 *  - `code-root` of the current project: the source is the FIRST entry of
 *    `code.specProjects` whose status (M64 `d6q5w2hz`) is neither
 *    `not-in-workspace` nor `no-releases` (2.1.121: `no-releases` replaces
 *    `no-briefs`; `briefs` lives in the codebase project, not in the
 *    specification); without such an entry there is none;
 *  - without `code-root`: the source is the current project when it has
 *    `pages`; without `pages` there is none.
 *
 * The module consumes the status alone — its conditions belong to M64 and are
 * computed there (`listCodeSpecProjects`), never re-derived here. The render
 * reads no content of the specification, only its identity and capabilities,
 * so neither the build state nor the machine's consent blocks it. No source
 * project → no context → an empty set.
 */
import type { CodeSpecProjectRow, CodeSpecProjectStatus } from '../../shared/code-spec-projects.js';
import { PAGES_CAPABILITY, projectCapabilitySet } from '../project-types/capabilities.js';
import { CODE_ROOT_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import { listCodeSpecProjects } from '../code-spec-projects/list-code-spec-projects.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { normalizeCodeConfig, readConfig } from '../config.js';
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

export interface ResolveSourceProjectInput {
  /** The current project — its registry id (`null` when not registered), name and capabilities. */
  current: { id: string | null; name: string; capabilities: ReadonlySet<string> };
  /**
   * The entries of `code.specProjects` with their statuses, in list order —
   * M64's `list_code_spec_projects` answer, read at this call. Read only when
   * the current project has `code-root`.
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
const UNKNOWN_TYPE_CAPABILITIES: ReadonlySet<string> = projectCapabilitySet([PAGES_CAPABILITY.name]);

export function resolveSourceProject(input: ResolveSourceProjectInput): SourceProject | null {
  const { current } = input;
  if (current.capabilities.has(CODE_ROOT_CAPABILITY_NAME)) {
    const entry = input.specProjects().find((row) => !NOT_A_SOURCE.has(row.status));
    if (!entry) return null;
    return {
      id: entry.id,
      name: entry.name ?? input.nameOf(entry.id) ?? entry.id,
      capabilities: input.capabilitiesOfCopy(entry.projectType ?? undefined) ?? UNKNOWN_TYPE_CAPABILITIES,
    };
  }
  if (!current.capabilities.has(PAGES_CAPABILITY.name) || current.id === null) return null;
  return { id: current.id, name: current.name, capabilities: current.capabilities };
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
 * `config.json` name, and — with `code-root` — the M64 list of
 * `code.specProjects` (config read per call, the composition, the states),
 * the type registry for the entry's capabilities (M57 `y7od19e7`, from the
 * copy in the record — no project opened) and the entry's name (ready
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
        listCodeSpecProjects({
          currentProjectId: deps.projectId,
          specProjects: normalizeCodeConfig(readConfig(deps.cwd)).specProjects,
          workspaceProjects: deps.registry.getWorkspace(deps.workspace.name)?.projects ?? [],
          states: deps.states?.() ?? new Map(),
          readyName,
          ...(deps.readyReleaseCount ? { readyReleaseCount: deps.readyReleaseCount } : {}),
          capabilitiesOfCopy,
        }).projects,
      capabilitiesOfCopy,
      nameOf: (id) => {
        const peer = deps.registry.getProject(deps.workspace, id);
        return peer ? (readPeerConfigSummary(peer.cwd).name ?? null) : null;
      },
    });
}
