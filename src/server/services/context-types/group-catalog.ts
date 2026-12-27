/**
 * 2.2.41 (L15 `6jkqb2h4`, M44 `8rnqx0vu`, external `xkyowcpq`) — what the start-up
 * check of the context-type registry reads from the agent library's group
 * catalog: which groups the file scope HIDES (`ukrycie`) and which identifiers
 * belong to a group. The registry names no group and no tool itself; both
 * answers come from the running library.
 *
 *  - Hidden set: `probeToolGating` asked with nothing removed (every group kept)
 *    under a soft file scope. A group the scope hides comes back in the report
 *    with the path field among its `impliedBy` (removal by implication names
 *    groups there instead). The probe is synchronous, so the answer is ready at
 *    start-up.
 *  - Membership: the adapter's group catalog (`CLAUDE_CODE_TOOL_GROUPS`), the
 *    same map `buildClaudeCodeToolPolicy` turns a removed group into.
 */

import { probeToolGating, type ToolGroup } from '@inharness-ai/agent-adapters';
import { CLAUDE_CODE_TOOL_GROUPS } from '@inharness-ai/agent-adapters/claude-code';

/** The answers the registry check needs from the library's group catalog. */
export interface BuiltinGroupCatalog {
  /** Whether the file scope hides `group` (`ukrycie`): its tools leave the turn's catalog unless restored. */
  hiddenByFileScope(group: string): boolean;
  /** The identifiers that belong to `group`, by the library's catalog; `[]` for a group it does not know. */
  membersOf(group: string): readonly string[];
}

type ProbeOptions = NonNullable<Parameters<typeof probeToolGating>[2]>;

/** The path field that makes a file scope active for the probe. */
const SCOPE_PATH_FIELDS: NonNullable<ProbeOptions['pathFields']> = ['disallowedPaths'];

/** The groups the file scope hides, asked of the library once: nothing removed, a soft scope, no restoration. */
function probeHiddenGroups(): Set<string> {
  const reports = probeToolGating('claude-code', [], {
    pathScope: 'soft',
    pathFields: SCOPE_PATH_FIELDS,
    autoApproveTools: [],
  });
  const fields = new Set<string>(SCOPE_PATH_FIELDS);
  return new Set(
    reports.filter((report) => (report.impliedBy ?? []).some((origin) => fields.has(origin))).map((report) => report.group),
  );
}

function isLibraryGroup(group: string): group is ToolGroup {
  return Object.prototype.hasOwnProperty.call(CLAUDE_CODE_TOOL_GROUPS, group);
}

let cached: BuiltinGroupCatalog | null = null;

/** The running library's group catalog (computed once per process). */
export function libraryGroupCatalog(): BuiltinGroupCatalog {
  if (cached) return cached;
  const hidden = probeHiddenGroups();
  cached = {
    hiddenByFileScope: (group) => hidden.has(group),
    membersOf: (group) => (isLibraryGroup(group) ? [...CLAUDE_CODE_TOOL_GROUPS[group]] : []),
  };
  return cached;
}
