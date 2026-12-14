/**
 * `code-tools` — M62's in-process MCP server: the agent's read-only surface
 * over the project's code root (the registry root of kind `sources`) and,
 * since 2.1.95, over the briefs and release deltas of the code project's
 * declared specification projects (M64).
 *
 * 2.1.95 (M62 `hi30kf0r`): the host builds the server from every catalog
 * record whose `internal` rendering is a `code-tools-…` tool — a rendering
 * `code-tools.<tool>` in the catalog ({@link codeToolsOperations}): the eight
 * code-root reads of `m62l3ops` and the spec-project reads of M64
 * `ygpbjnpf` (2.1.121: `get_spec_project_scope`, `spec_project_release_diff`
 * and `spec_project_release_show`, over released states only; the two brief
 * reads are gone). Removed: the server built from the code-root records alone. It
 * is registered OUTSIDE the pool — no value whose row takes `pula` gets it; it
 * is a position of the `code_reader` row here and of the `codebase_chat` row
 * in M74 (M44 `7q3ny9bb`, 2.1.151 M62 `hi30kf0r`). The registration
 * exists only in a project with the `code-root` capability
 * ({@link codeToolsMountCondition}; the project context builds the factory
 * only when the registry has a `sources` root).
 *
 * The rendering is a pure adapter: each tool maps its wire arguments onto the
 * one function of its operation and its result or refusal back. Every tool
 * carries the records' one hint, `readOnlyHint`.
 */

import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { CATALOG, type OperationDeclaration } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { CodeRootError, type CodeRootReader } from '../code-root/code-root-reader.js';
import { CodeRoots } from '../code-root/code-roots.js';
import {
  CODE_TOOLS_SERVER,
  GET_CODE_BLAME_DESCRIPTION,
  GET_CODE_COMMIT_DESCRIPTION,
  GET_CODE_DIFF_DESCRIPTION,
  GET_CODE_FILE_DESCRIPTION,
  LIST_CODE_COMMITS_DESCRIPTION,
  LIST_CODE_REFS_DESCRIPTION,
  LIST_CODE_TREE_DESCRIPTION,
  SEARCH_CODE_DESCRIPTION,
  GET_SPEC_PROJECT_SCOPE_DESCRIPTION,
  SPEC_PROJECT_RELEASE_DIFF_DESCRIPTION,
  SPEC_PROJECT_RELEASE_SHOW_DESCRIPTION,
} from '../code-root/code-tools-schema.js';
import {
  getSpecProjectScope,
  specProjectReleaseDiff,
  specProjectReleaseShow,
  SpecProjectReadError,
  type GetSpecProjectScopeArgs,
  type SpecProjectReadsDeps,
  type SpecProjectReleaseDiffArgs,
  type SpecProjectReleaseShowArgs,
} from '../code-spec-projects/spec-project-reads.js';

import { CODE_ROOT_CAPABILITY_NAME } from '../../shared/root-kinds.js';

registerCoreOperations();

export { CODE_TOOLS_SERVER };

/** The capability the server's registration requires (M62 `1giw9mje`). */
export const CODE_ROOT_CAPABILITY = CODE_ROOT_CAPABILITY_NAME;

/** The records' hints: `readOnlyHint` alone. */
const READ_ONLY = { readOnlyHint: true } as const;

export interface CodeToolsOptions {
  /**
   * The reader of `list_code_refs` (the repository is one per project): the
   * first code root.
   */
  reader: CodeRootReader;
  /**
   * 2.1.169 (M62 `bo0doz5l`, `56jbdmmg`, `dntcorie`): every code root of the
   * project, by `rootId` — the file operations and blame resolve their root
   * here (missing `rootId` → INVALID_ARGUMENT, a root outside the `sources`
   * roots → ROOT_NOT_FOUND); search and the history reads take an optional
   * `rootId` and group their answer by root. Omitted: the one root of `reader`.
   */
  roots?: CodeRoots;
  projectId: string | null;
  /**
   * 2.1.95 (M64 `ygpbjnpf`): the sources of the reads over the code
   * project's declared specification projects. Required: every `code-tools-…`
   * rendering of the catalog is on the server (M62 `hi30kf0r`), these
   * included.
   */
  specProjects: SpecProjectReadsDeps;
}

const PREFIX = `${CODE_TOOLS_SERVER}.`;

/**
 * 2.1.95 (M62 `hi30kf0r`) — the catalog records the server is built from: every
 * operation with an `internal` rendering on `code-tools`, each with the tool
 * name of that rendering, in catalog order (the order of the `<tooling>` line,
 * `szablon-tooling-code-tools`, M62 `fquip4c8`).
 */
export function codeToolsOperations(): Array<{ operation: OperationDeclaration; tool: string }> {
  const out: Array<{ operation: OperationDeclaration; tool: string }> = [];
  for (const operation of CATALOG.list()) {
    for (const rendering of operation.renderings?.internal ?? []) {
      if (rendering.startsWith(PREFIX)) out.push({ operation, tool: rendering.slice(PREFIX.length) });
    }
  }
  return out;
}

/** One tool's adapter: its record's description and the call of its operation's one function. */
interface CodeToolAdapter {
  description: string;
  call: (opts: CodeToolsOptions, args: Record<string, unknown>) => Promise<unknown>;
}

/** The code roots of the call: the declared set, or the one root of `reader`. */
const rootsOf = (o: CodeToolsOptions): CodeRoots => o.roots ?? new CodeRoots([o.reader]);

/** Split `rootId` off the wire arguments of a file operation addressed by `(rootId, path)`. */
function byRoot(o: CodeToolsOptions, a: Record<string, unknown>): { reader: CodeRootReader; rest: Record<string, unknown> } {
  const { rootId, ...rest } = a;
  return { reader: rootsOf(o).resolve(rootId), rest };
}

// The wire arguments are already validated against the tool's schema.
const ADAPTERS: Record<string, CodeToolAdapter> = {
  // 2.1.169 (M62 `bo0doz5l`): the file is addressed by `(rootId, path)`.
  list_code_tree: {
    description: LIST_CODE_TREE_DESCRIPTION,
    call: (o, a) => {
      const { reader, rest } = byRoot(o, a);
      return reader.listTree(rest as { path?: string; limit?: number; offset?: number });
    },
  },
  get_code_file: {
    description: GET_CODE_FILE_DESCRIPTION,
    call: (o, a) => {
      const { reader, rest } = byRoot(o, a);
      return reader.getFile(rest as { path: string; ref?: string; startLine?: number; endLine?: number });
    },
  },
  // 2.1.169 (M62 `56jbdmmg`): an optional `rootId`; the answer grouped by code root.
  search_code: {
    description: SEARCH_CODE_DESCRIPTION,
    call: (o, a) =>
      rootsOf(o).search(a as { pattern: string; rootId?: string; pathPrefix?: string; limit?: number; offset?: number }),
  },
  list_code_refs: { description: LIST_CODE_REFS_DESCRIPTION, call: (o) => o.reader.listRefs() },
  list_code_commits: {
    description: LIST_CODE_COMMITS_DESCRIPTION,
    call: (o, a) => rootsOf(o).listCommits(a as { range?: string; rootId?: string; path?: string; limit?: number }),
  },
  get_code_commit: { description: GET_CODE_COMMIT_DESCRIPTION, call: (o, a) => rootsOf(o).getCommit(a as { sha: string }) },
  get_code_blame: {
    description: GET_CODE_BLAME_DESCRIPTION,
    call: (o, a) =>
      rootsOf(o).getBlame(a as { rootId: string; path: string; ref?: string; startLine: number; endLine: number }),
  },
  get_code_diff: {
    description: GET_CODE_DIFF_DESCRIPTION,
    call: (o, a) => rootsOf(o).getDiff(a as { from: string; to: string; rootId?: string; path?: string }),
  },
  // 2.1.95 (M64 `ygpbjnpf`): the reads of the declared specification projects;
  // 2.1.121: released states only, the scope first.
  get_spec_project_scope: {
    description: GET_SPEC_PROJECT_SCOPE_DESCRIPTION,
    call: (o, a) => getSpecProjectScope(o.specProjects, a as unknown as GetSpecProjectScopeArgs),
  },
  spec_project_release_diff: {
    description: SPEC_PROJECT_RELEASE_DIFF_DESCRIPTION,
    call: (o, a) => specProjectReleaseDiff(o.specProjects, a as unknown as SpecProjectReleaseDiffArgs),
  },
  // 2.1.118 (M64 `ygpbjnpf`): the state of a declared spec project's pages and entities.
  spec_project_release_show: {
    description: SPEC_PROJECT_RELEASE_SHOW_DESCRIPTION,
    call: (o, a) => specProjectReleaseShow(o.specProjects, a as unknown as SpecProjectReleaseShowArgs),
  },
};

export function buildCodeToolsServer(opts: CodeToolsOptions): CapturedMcpServer {
  const tools = codeToolsOperations().map(({ operation, tool }) => {
    const adapter = ADAPTERS[tool];
    if (!adapter) {
      throw new Error(`code-tools: the catalog renders '${operation.name}' as '${PREFIX}${tool}', but the server has no adapter for it`);
    }
    return mcpTool(
      tool,
      adapter.description,
      operation.inputSchema,
      async (args: Record<string, unknown>) => {
        try {
          const result = await adapter.call(opts, args);
          return toolSuccess(result, { operation: operation.name, channel: 'internal', project: opts.projectId });
        } catch (err) {
          if (err instanceof CodeRootError) return toolError(err.code, err.message, err.hint);
          if (err instanceof SpecProjectReadError) return toolError(err.code, err.message, err.hint, err.extra);
          return toolFailure(err);
        }
      },
      READ_ONLY,
    );
  });
  return createMcpServer({ name: CODE_TOOLS_SERVER, tools });
}

/**
 * 2.1.89 (M62 `hi30kf0r`, `1giw9mje`) — the mount condition of `code-tools`,
 * held by its owner: the server exists only in a project with the `code-root`
 * capability. A turn without a capability set (hand-built rigs) mounts it.
 */
export function codeToolsMountCondition(turn: { capabilities?: ReadonlySet<string> }): boolean {
  return turn.capabilities === undefined || turn.capabilities.has(CODE_ROOT_CAPABILITY);
}

/** What a project context hands the turn: a fresh `code-tools` server per query. */
export interface CodeToolsFactory {
  build(): CapturedMcpServer;
}
