/**
 * `code-tools` — M62's in-process MCP server: the agent's read-only surface
 * over the project's code root (the registry root of kind `sources`).
 *
 * 2.1.89 (M62 `hi30kf0r`, `m62l3ops`): the host builds the server from the
 * eight `spec-operation` records and registers it OUTSIDE the pool — no value
 * whose row takes `pula` gets it; it is a position of the `code_reader` row
 * (M44 `7q3ny9bb`). The registration exists only in a project with the
 * `code-root` capability ({@link codeToolsMountCondition}; the project context
 * builds the factory only when the registry has a `sources` root).
 *
 * The rendering is a pure adapter: each tool maps its wire arguments onto the
 * one function of its operation in {@link CodeRootReader} and its result or
 * refusal back. Every tool carries the records' one hint, `readOnlyHint`.
 */

import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { CodeRootError, type CodeRootReader } from '../code-root/code-root-reader.js';
import {
  CODE_TOOLS_SERVER,
  GET_CODE_BLAME_DESCRIPTION,
  GET_CODE_BLAME_INPUT_SCHEMA,
  GET_CODE_COMMIT_DESCRIPTION,
  GET_CODE_COMMIT_INPUT_SCHEMA,
  GET_CODE_DIFF_DESCRIPTION,
  GET_CODE_DIFF_INPUT_SCHEMA,
  GET_CODE_FILE_DESCRIPTION,
  GET_CODE_FILE_INPUT_SCHEMA,
  LIST_CODE_COMMITS_DESCRIPTION,
  LIST_CODE_COMMITS_INPUT_SCHEMA,
  LIST_CODE_REFS_DESCRIPTION,
  LIST_CODE_REFS_INPUT_SCHEMA,
  LIST_CODE_TREE_DESCRIPTION,
  LIST_CODE_TREE_INPUT_SCHEMA,
  SEARCH_CODE_DESCRIPTION,
  SEARCH_CODE_INPUT_SCHEMA,
  GET_SPEC_PROJECT_BRIEF_DESCRIPTION,
  GET_SPEC_PROJECT_BRIEF_INPUT_SCHEMA,
  LIST_SPEC_PROJECT_BRIEFS_DESCRIPTION,
  LIST_SPEC_PROJECT_BRIEFS_INPUT_SCHEMA,
  SPEC_PROJECT_RELEASE_DIFF_DESCRIPTION,
  SPEC_PROJECT_RELEASE_DIFF_INPUT_SCHEMA,
} from '../code-root/code-tools-schema.js';
import {
  getSpecProjectBrief,
  listSpecProjectBriefs,
  specProjectReleaseDiff,
  SpecProjectReadError,
  type GetSpecProjectBriefArgs,
  type ListSpecProjectBriefsArgs,
  type SpecProjectReadsDeps,
  type SpecProjectReleaseDiffArgs,
} from '../code-spec-projects/spec-project-reads.js';

import { CODE_ROOT_CAPABILITY_NAME } from '../../shared/root-kinds.js';

export { CODE_TOOLS_SERVER };

/** The capability the server's registration requires (M62 `1giw9mje`). */
export const CODE_ROOT_CAPABILITY = CODE_ROOT_CAPABILITY_NAME;

/** The records' hints: `readOnlyHint` alone. */
const READ_ONLY = { readOnlyHint: true } as const;

export interface CodeToolsOptions {
  reader: CodeRootReader;
  projectId: string | null;
  /**
   * 2.1.95 (M64 `ygpbjnpf`): the sources of the three reads over the code
   * project's declared specification projects. Absent (rigs, a project without
   * M64) ⇒ the server carries the eight code-root reads alone.
   */
  specProjects?: SpecProjectReadsDeps;
}

export function buildCodeToolsServer(opts: CodeToolsOptions): CapturedMcpServer {
  const { reader } = opts;
  const run =
    <A>(operation: string, fn: (args: A) => Promise<unknown>) =>
    async (args: Record<string, unknown>) => {
      try {
        // The wire arguments are already validated against the tool's schema.
        const result = await fn(args as A);
        return toolSuccess(result, { operation, channel: 'internal', project: opts.projectId });
      } catch (err) {
        if (err instanceof CodeRootError) return toolError(err.code, err.message, err.hint);
        if (err instanceof SpecProjectReadError) return toolError(err.code, err.message, err.hint, err.extra);
        return toolFailure(err);
      }
    };

  // 2.1.89 (M62 `fquip4c8`): declaration order is the order of the `<tooling>`
  // line (`szablon-tooling-code-tools`), which the prompt derives from the mount.
  const tools = [
    mcpTool(
      'list_code_tree',
      LIST_CODE_TREE_DESCRIPTION,
      LIST_CODE_TREE_INPUT_SCHEMA,
      run('list_code_tree', (a: { path?: string; limit?: number; offset?: number }) => reader.listTree(a)),
      READ_ONLY,
    ),
    mcpTool(
      'get_code_file',
      GET_CODE_FILE_DESCRIPTION,
      GET_CODE_FILE_INPUT_SCHEMA,
      run('get_code_file', (a: { path: string; ref?: string; startLine?: number; endLine?: number }) => reader.getFile(a)),
      READ_ONLY,
    ),
    mcpTool(
      'search_code',
      SEARCH_CODE_DESCRIPTION,
      SEARCH_CODE_INPUT_SCHEMA,
      run('search_code', (a: { pattern: string; pathPrefix?: string; limit?: number; offset?: number }) => reader.search(a)),
      READ_ONLY,
    ),
    mcpTool(
      'list_code_refs',
      LIST_CODE_REFS_DESCRIPTION,
      LIST_CODE_REFS_INPUT_SCHEMA,
      run('list_code_refs', () => reader.listRefs()),
      READ_ONLY,
    ),
    mcpTool(
      'list_code_commits',
      LIST_CODE_COMMITS_DESCRIPTION,
      LIST_CODE_COMMITS_INPUT_SCHEMA,
      run('list_code_commits', (a: { range?: string; path?: string; limit?: number }) => reader.listCommits(a)),
      READ_ONLY,
    ),
    mcpTool(
      'get_code_commit',
      GET_CODE_COMMIT_DESCRIPTION,
      GET_CODE_COMMIT_INPUT_SCHEMA,
      run('get_code_commit', (a: { sha: string }) => reader.getCommit(a)),
      READ_ONLY,
    ),
    mcpTool(
      'get_code_blame',
      GET_CODE_BLAME_DESCRIPTION,
      GET_CODE_BLAME_INPUT_SCHEMA,
      run('get_code_blame', (a: { path: string; ref?: string; startLine: number; endLine: number }) => reader.getBlame(a)),
      READ_ONLY,
    ),
    mcpTool(
      'get_code_diff',
      GET_CODE_DIFF_DESCRIPTION,
      GET_CODE_DIFF_INPUT_SCHEMA,
      run('get_code_diff', (a: { from: string; to: string; path?: string }) => reader.getDiff(a)),
      READ_ONLY,
    ),
  ];
  // 2.1.95 (M64 `ygpbjnpf`): the reads of the declared specification projects —
  // class `read`, rendered here in `internal`, each with the records' one hint.
  const specProjects = opts.specProjects;
  if (specProjects) {
    tools.push(
      mcpTool(
        'list_spec_project_briefs',
        LIST_SPEC_PROJECT_BRIEFS_DESCRIPTION,
        LIST_SPEC_PROJECT_BRIEFS_INPUT_SCHEMA,
        run('list_spec_project_briefs', (a: ListSpecProjectBriefsArgs) => listSpecProjectBriefs(specProjects, a)),
        READ_ONLY,
      ),
      mcpTool(
        'get_spec_project_brief',
        GET_SPEC_PROJECT_BRIEF_DESCRIPTION,
        GET_SPEC_PROJECT_BRIEF_INPUT_SCHEMA,
        run('get_spec_project_brief', (a: GetSpecProjectBriefArgs) => getSpecProjectBrief(specProjects, a)),
        READ_ONLY,
      ),
      mcpTool(
        'spec_project_release_diff',
        SPEC_PROJECT_RELEASE_DIFF_DESCRIPTION,
        SPEC_PROJECT_RELEASE_DIFF_INPUT_SCHEMA,
        run('spec_project_release_diff', (a: SpecProjectReleaseDiffArgs) => specProjectReleaseDiff(specProjects, a)),
        READ_ONLY,
      ),
    );
  }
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
