import { PLAN_MODE_DENY_GROUPS, probeToolGating, type ToolGroup } from '@inharness-ai/agent-adapters';
import { readConfig } from '../config.js';

/**
 * 0.2.53 (M18 II): the built-in tool posture of a turn, in one place.
 *
 * Two axes, two lifetimes, ONE union:
 *
 *  - the PROJECT CONSTANT — `agent.disableDirectFilesystemAccess` (default `true`)
 *    denies `file-read` / `file-write` / `shell` for the whole thread;
 *  - the PER-TURN PRESET — `planMode` desugars, inside the library, to
 *    `PLAN_MODE_DENY_GROUPS` (`file-write` + `shell`).
 *
 * The result is a SUM, never a weakening: a project that leaves the flag off does
 * not thereby soften plan mode, and plan mode does not widen access. Both are
 * deny-only, so union is the only composition that can be correct.
 *
 * This function is the single builder every `adapter.execute` call-site uses.
 * No call-site is allowed its own branch — that is the whole point of it living
 * here, beside `resolveAgentExecutionScope`, which resolves the OTHER (path)
 * axis the same way.
 *
 * NOTE — built-ins only. MCP is outside the gating without exception: the
 * library cannot classify opaque MCP tool names, so `reference-tools`,
 * `entity-tools`, `plan-tools`, `release-tools`, `skill-tools`, `c4s-tools` and
 * `transagent-tools` survive a full file+shell deny untouched. That is what
 * makes the default posture workable at all: the spec is still fully readable
 * and writable, just only through core operations.
 */
export const DIRECT_FILESYSTEM_DENY_GROUPS: readonly ToolGroup[] = ['file-read', 'file-write', 'shell'];

/**
 * 2.1.128 (M05 `tpyeltwu`) — the group policy ONE turn hands the adapter.
 *
 *  - `keepToolGroups` — the groups the thread's registry row keeps (`Grupy
 *    wbudowane`), minus {@link DIRECT_FILESYSTEM_DENY_GROUPS} when the project
 *    blocks direct file access. Every library group outside it — `orchestration`,
 *    `product-surface`, `mcp-resources` included — is taken away in the turn.
 *  - `planMode` — the effective plan-mode flag, carried as the library's preset
 *    and NEVER folded into `keepToolGroups`, so toggling it between turns leaves
 *    the keep-list unchanged.
 *  - `subagentsExclusive` — `true` only when the row brings a subagent: the
 *    spawn tool then admits this turn's definitions only.
 *
 * There is no turn without a policy: the keep-list is always present (possibly
 * empty), so no turn gets the SDK's full built-in catalogue.
 */
export interface AgentToolPolicy {
  keepToolGroups: ToolGroup[];
  planMode: boolean;
  subagentsExclusive: boolean;
}

export interface ResolveAgentToolPolicyInput {
  cwd: string;
  /** The groups the thread's row keeps (`rowKeptGroups(row)`). A row never restores a group the project setting takes. */
  rowKeptGroups: readonly ToolGroup[];
  /** The turn's effective plan-mode flag (`effectivePlanMode(row, thread.planMode)`). */
  planMode: boolean;
  /** Whether the thread's row brings a subagent (`row.subagent !== null`). */
  rowHasSubagent: boolean;
}

/**
 * The single builder of a turn's group policy (M05 `tpyeltwu`, `qf9ef1jb`).
 *
 * Reads `agent.disableDirectFilesystemAccess` per call. It never reads
 * `agent.allowedPaths`: widening the directory scope widens no tool catalogue
 * (`qf9ef1jb`), and the path scope — the hard sandbox included — is resolved
 * separately by `resolveAgentExecutionScope`, unaffected by this policy.
 */
export function resolveAgentToolPolicy(input: ResolveAgentToolPolicyInput): AgentToolPolicy {
  const cfg = readConfig(input.cwd);
  const removed = new Set<ToolGroup>(cfg.agent.disableDirectFilesystemAccess ? DIRECT_FILESYSTEM_DENY_GROUPS : []);
  const keepToolGroups = [...new Set(input.rowKeptGroups)].filter((g) => !removed.has(g));
  return {
    keepToolGroups,
    planMode: input.planMode,
    subagentsExclusive: input.rowHasSubagent,
  };
}

export interface ResolveAgentToolGroupsInput {
  cwd: string;
  /** The turn's effective plan-mode flag (thread flag, or forced by the context type). */
  planMode: boolean;
  /**
   * 2.1.88 (M44 `3f5ej79s`, L15 `Grupy wbudowane`): the groups the thread's
   * registry row ADDITIONALLY denies — since 2.1.128 every library group the row
   * does not keep (`rowKeptGroups`). Added to the sum, never
   * subtracted: a row cannot restore a group the project setting or plan mode
   * took. Omitted = none, so call-sites without a thread (AC audit) are unchanged.
   */
  rowGroups?: readonly ToolGroup[];
}

/**
 * The turn's groups = the project setting's ∪ the row's `Grupy wbudowane` ∪ the
 * plan preset when plan mode is effective. Deny-only, so union is the only
 * composition that can be correct.
 *
 * @deprecated 2.1.128 (M05 `tpyeltwu`): a turn carries a keep-list policy —
 * use {@link resolveAgentToolPolicy}. Kept only until the remaining call-site
 * (`runAgentTurn`) moves to the policy; the row-less plugin envelope turn
 * (`resolveAgentTurnScope`) derives its deny-list from the policy already.
 */
export function resolveAgentToolGroups(input: ResolveAgentToolGroupsInput): ToolGroup[] {
  const cfg = readConfig(input.cwd);
  const groups = new Set<ToolGroup>();
  if (cfg.agent.disableDirectFilesystemAccess) {
    for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) groups.add(g);
  }
  for (const g of input.rowGroups ?? []) groups.add(g);
  if (input.planMode) {
    for (const g of PLAN_MODE_DENY_GROUPS) groups.add(g);
  }
  return [...groups];
}

/**
 * The groups this architecture CANNOT enforce, asked synchronously BEFORE
 * dispatch. A non-empty result must refuse the turn: degradation is a refusal
 * here, not a silently ignored policy. On `claude-code` every group is
 * enforceable (at `soft` strength), so this is defensive — it is what makes the
 * contract real on any other architecture.
 */
export function unenforceableToolGroups(architecture: string, groups: readonly ToolGroup[]): ToolGroup[] {
  if (groups.length === 0) return [];
  return probeToolGating(architecture, groups)
    .filter((report) => !report.enforceable)
    .map((report) => report.group);
}
