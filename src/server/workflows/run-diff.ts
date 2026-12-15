/**
 * 2.1.129 — M66 (Workflow Runs): the diff of a workflow run, shared by the
 * `get_run_diff` tool (`workflow-tools`, mcp-tool `workflow-tools-get-run-diff`)
 * and any REST reader of the same operation (spec-operation `get-run-diff`).
 *
 *  - Without `scope`: the working tree against the run's `baseSha`.
 *  - With `scope` (an instance path prefix, e.g. `waves[0]/units[2]`): the
 *    changes of the run's commits whose `C4s-Step` trailer starts with
 *    `scope`, and — while the current instance lies in `scope` — the
 *    uncommitted changes of the tree since the run's last commit. A commit of
 *    the run outside `scope` adds nothing. 2.1.176: a stop commit enters by
 *    the path of its `C4s-Step` (`at` of a `waiting`, `cursor` of an
 *    interruption) like any commit of the run; for a stopped run the current
 *    instance is its `cursor`.
 *  - Always without the `workflow-runs` root's directory and without ignored
 *    files; a moved file is `renamed` with its old path in `from`.
 *  - A `scope` no instance of the run file matches refuses `SCOPE_NOT_FOUND`.
 */
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import { DomainError } from '../services/tags.js';
import { composedDiff, unitDiff, type ExcludedRoot, type UnitDiffResult } from '../implementations/unit-diff.js';
import { runCommits } from './run-git.js';

/** `get_run_diff`'s refusal of a `scope` that names no instance of the run. */
export const SCOPE_NOT_FOUND = 'SCOPE_NOT_FOUND';

/**
 * Whether instance path `instancePath` lies in `scope`: equal to it, or
 * continuing it at a segment (`/`) or an index (`[`) boundary —
 * `waves[0]/units[2]` holds `waves[0]/units[2]/builder` but not
 * `waves[0]/units[20]`, and `waves[0]/units` holds every `waves[0]/units[i]`.
 */
export function inRunScope(instancePath: string, scope: string): boolean {
  if (instancePath === scope) return true;
  if (!instancePath.startsWith(scope)) return false;
  const next = instancePath[scope.length];
  return next === '/' || next === '[';
}

/** The scope as given, without surrounding blanks and a trailing `/`. */
function normalScope(scope: string): string {
  return scope.trim().replace(/\/+$/, '');
}

export interface RunDiffInput {
  /** The commit repository of the run. */
  repoRoot: string;
  /** The `workflow-runs` root, left out wherever it lies. */
  runsRoot: ExcludedRoot;
  file: WorkflowRunFile;
  /** The commit scope's paths, repository-relative (`.` for the whole tree). */
  include: readonly string[];
  /** Instance path prefix; absent — the whole run. */
  scope?: string;
  /** The instance the caller runs; its uncommitted changes count only while it lies in `scope`. `null` — none. */
  currentPath?: string | null;
  stat?: boolean;
  fromPath?: string;
  budgetChars?: number;
}

/** The run's diff (see the module comment). */
export async function runDiff(input: RunDiffInput): Promise<UnitDiffResult> {
  const common = {
    include: input.include,
    stat: input.stat === true,
    ...(input.fromPath !== undefined ? { fromPath: input.fromPath } : {}),
    ...(input.budgetChars !== undefined ? { budgetChars: input.budgetChars } : {}),
  };
  if (input.scope === undefined) return unitDiff(input.repoRoot, input.runsRoot, input.file.baseSha, common);

  const scope = normalScope(input.scope);
  if (scope === '' || !Object.keys(input.file.nodes).some((p) => inRunScope(p, scope))) {
    throw new DomainError(
      SCOPE_NOT_FOUND,
      `no node instance of the run '${input.file.id}' lies in scope '${input.scope}'`,
      'pass an instance path from your prompt or from get_run_overview, or omit `scope`',
    );
  }
  const commits = await runCommits(input.repoRoot, input.file.id);
  const inScope = commits.filter((c) => c.step !== null && inRunScope(c.step, scope)).map((c) => c.sha).reverse();
  const current = input.currentPath ?? null;
  const worktreeSince = current !== null && inRunScope(current, scope) ? (commits[0]?.sha ?? input.file.baseSha) : null;
  return composedDiff(input.repoRoot, input.runsRoot, { commits: inScope, worktreeSince }, common);
}
