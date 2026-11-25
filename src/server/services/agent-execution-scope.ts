import path from 'node:path';
import { architectureCapabilities, type Architecture } from '@inharness-ai/agent-adapters';
import { RootRegistry } from '../roots/registry.js';
import { readConfig } from '../config.js';
import { resolveAgentPathScope } from './agent-path-scope.js';
import { resolveAgentToolGroups } from './agent-tool-posture.js';
import type { ToolGroup } from '@inharness-ai/agent-adapters';
import type { Root } from '../../shared/types.js';
import { SANDBOX_REQUIRED_MESSAGE } from '../../shared/agent-turn.js';
import type { SessionConfigSnapshot } from './session-config.js';

/**
 * 0.2.8 (A19): the ONE place that composes an agent turn's filesystem scope from
 * config. Every `adapter.execute` call site in the server goes through here — the chat
 * turn (`routes/agent-turn.ts`) and the AC analysis turn, which since 0.2.79 runs
 * from the `c4s-plugin-ac` envelope and reaches this module through
 * `MountContext.agentScope` — so the implicit artifact deny-set can never
 * again be present on one path and absent on the other, and cannot be dropped by
 * an envelope re-deriving the scope for itself.
 *
 * Config is read **per call** (`readConfig` is a pure disk read, no cache), so editing
 * `.claude4spec/config.json` takes effect on the next NEW thread without a process
 * restart. Do NOT hoist this call to service construction time. 0.2.113: a resumed
 * turn does not take the fresh result — `withSessionScope` pins it to the scope the
 * session opened with.
 *
 * The path arithmetic itself stays in `resolveAgentPathScope` (roots folding, artifact
 * deny-set, absolute normalization); this module adds only the config read and the
 * `claude_sandbox` shape the adapter expects.
 */
export interface AgentExecutionScope {
  /** Resolved absolute allow-list (root dirs outside cwd + user's `agent.allowedPaths`). */
  allowedPaths: string[];
  /** Resolved absolute deny-list (implicit artifact deny-set ∪ user's `agent.disallowedPaths`). */
  disallowedPaths: string[];
  /** The implicit artifact deny-set alone (subset of `disallowedPaths`), for the prompt block. */
  artifactDenyDirs: string[];
  /** Raw `agent.allowedPaths` from config — the soft (prompt) layer renders these verbatim. */
  userAllowedPaths: string[];
  /** Raw `agent.disallowedPaths` from config — same. */
  userDisallowedPaths: string[];
  /** 0.2.13 item 28: the page roots, denied for WRITE only. Rendered in the prompt block too. */
  pageRootDirs: string[];
  /**
   * The hard layer: `architectureConfig.claude_sandbox`.
   *
   * `denyRead` and `denyWrite` were the same list until 0.2.13, and for the artifact dirs
   * they still are: an artifact dir the agent may not hand-edit is also one it should not
   * read around the MCP tools, because those tools serve every read of it.
   *
   * Item 28 is what splits them. A page must stay READABLE by the built-in tools — no
   * operation hands back raw page markdown for a `Grep`-style prose sweep, and the M05
   * prompt tells the agent to run exactly that sweep — while its WRITE channel has to
   * close, so `create_page` / `update_page` / `delete_page` / `update_sections` become the
   * only path. Symmetric denial would have bought the block at the cost of the agent's
   * ability to find anything.
   *
   * ## MEASURED, 0.2.13: on a host WITH an OS sandbox this list is not enforced at all
   *
   * Do not read the field names as a guarantee. `agent-adapters` branches on
   * `pathScope.strength`, and the two arms are the opposite way round from what one would
   * assume:
   *
   *   - `strength === 'soft'` (no seatbelt/bubblewrap) → `permissionMode: 'dontAsk'` plus
   *     real `settings.permissions.deny` rules built from `disallowedPaths`. This works.
   *   - `strength === 'hard'` → `permissionMode: 'bypassPermissions'`,
   *     `allowDangerouslySkipPermissions: true`, NO deny rules, and the lists handed to
   *     `options.sandbox.filesystem` instead — which the Agent SDK documents as NOT the
   *     filesystem restriction mechanism ("Filesystem access: use Read and Edit permission
   *     rules"; the sandbox settings control sandbox BEHAVIOUR). So nothing gates the
   *     filesystem.
   *
   * Verified by running it: on macOS (seatbelt present) a chat turn wrote both
   * `pages/probe.md` AND `.claude4spec/entities/probe-artifact.md` with the built-in
   * `Write`, unrefused. The second one is the 0.1.130 artifact hard-lock, which predates
   * this release by a long way — so this is a pre-existing gap that item 28 inherits, not
   * one it introduces, and it cannot be closed from this module: expressing "deny write,
   * allow read" needs an API `disallowedPaths` does not have (it renders as a symmetric
   * Read+Edit+Write triple).
   *
   * Until the vendor side is fixed, the effective gate on a developer machine is the
   * `<agent_path_scope>` prompt block. Filed as a patch against the brief; keep this list
   * correct so the block starts working the moment that lands.
   */
  claudeSandbox: {
    enabled: true;
    filesystem: { denyRead: string[]; denyWrite: string[]; allowWrite: string[] };
  };
}

export interface ResolveAgentExecutionScopeInput {
  cwd: string;
  /**
   * 0.1.96 multiroot: the project's effective page roots. Boot config plus the CLI
   * `--pages` override, so it is NOT always `readConfig(cwd).roots` — callers must pass
   * the same list the rest of the project uses (`ProjectContext.roots`).
   */
  roots: Root[];
  /**
   * 2.1.89 (M62 `m62ctxreg`, m62-requires-m05): the project's capability set. The
   * capability-gated system roots (`sources` with `code-root`, dir `.`,
   * `agentDirectFs: nie`) join the registry only with it, so the project base lands
   * on the deny-list and the turn needs the hard sandbox. Absent = the ungated
   * system roots only (rigs, call-sites without a project).
   *
   * The key is REQUIRED (the value may be `undefined`): every caller has to say
   * which set it resolves against. Twice a call site built a scope without it and
   * a Codebase turn lost its `sources` deny entry; the compiler now catches that.
   */
  capabilities: ReadonlySet<string> | undefined;
}

export function resolveAgentExecutionScope(
  input: ResolveAgentExecutionScopeInput,
): AgentExecutionScope {
  const cfg = readConfig(input.cwd);
  const userAllowedPaths = cfg.agent?.allowedPaths ?? [];
  const userDisallowedPaths = cfg.agent?.disallowedPaths ?? [];
  const scope = resolveAgentPathScope({
    cwd: input.cwd,
    // 2.1.8: the root registry — user roots (kind `pages`) plus the system roots.
    roots: new RootRegistry(input.roots, input.capabilities ? { capabilities: input.capabilities } : {}).list(),
    allowedPaths: userAllowedPaths,
    disallowedPaths: userDisallowedPaths,
  });
  return {
    ...scope,
    userAllowedPaths,
    userDisallowedPaths,
    claudeSandbox: {
      enabled: true,
      filesystem: {
        denyRead: scope.disallowedPaths,
        denyWrite: [...scope.disallowedPaths, ...scope.pageRootDirs],
        allowWrite: scope.allowedPaths,
      },
    },
  };
}

/** The directory a brief-implementation builder may not touch, relative to the code root (M65 `8042q158`). */
export const IMPLEMENTATION_BUILDER_BANNED_DIR = '.claude4spec';

/**
 * 2.1.103 (M65 `8042q158`, `iwlvtnj7`, `m65-requires-m05`) — the path scope of a
 * brief-implementation BUILDER turn: the code root is the scope (allowed for read
 * and write), `.claude4spec/` under it is banned. The SYSTEM deny entry that
 * covers the code root (the `sources` root's `agentDirectFs: nie`, which puts the
 * project base on the deny-list for every other value — an `artifactDenyDirs`
 * entry equal to the code root or an ancestor of it) is lifted for this turn
 * alone. Every other deny entry stays: the other artifact dirs, and every user
 * `agent.disallowedPaths` entry — even one that covers the code root or the
 * project base (the user's word wins; such a builder cannot touch the code, and
 * that is the user's choice). The banned directory joins them. The page roots do
 * not apply (a Codebase project has none). The other roles hold no built-in at
 * all, so they keep the scope as resolved.
 *
 * `cwd` is the base the user's relative entries resolve against (as
 * `resolveAgentPathScope` resolved them).
 */
export function implementationBuilderScope(
  scope: AgentExecutionScope,
  codeRoot: string,
  cwd: string,
): AgentExecutionScope {
  const root = path.resolve(codeRoot);
  const banned = path.join(root, IMPLEMENTATION_BUILDER_BANNED_DIR);
  const coversRoot = (p: string): boolean => {
    const rel = path.relative(path.resolve(p), root);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  const userDeny = new Set(scope.userDisallowedPaths.map((p) => path.resolve(cwd, p)));
  const lifted = new Set(scope.artifactDenyDirs.map((p) => path.resolve(p)).filter((p) => coversRoot(p) && !userDeny.has(p)));
  const disallowedPaths = [...new Set([...scope.disallowedPaths.filter((p) => !lifted.has(path.resolve(p))), banned])];
  const artifactDenyDirs = [...new Set([...scope.artifactDenyDirs.filter((p) => !coversRoot(p)), banned])];
  const allowedPaths = [root];
  return {
    ...scope,
    allowedPaths,
    disallowedPaths,
    artifactDenyDirs,
    pageRootDirs: [],
    claudeSandbox: {
      enabled: true,
      filesystem: { denyRead: disallowedPaths, denyWrite: disallowedPaths, allowWrite: allowedPaths },
    },
  };
}

/**
 * 0.2.113: the scope is fixed for a SESSION's lifetime. On a resumed turn whose
 * snapshot records the resolved scope under the 0.2.113 contract (`lockedConfig`
 * present), that recorded scope replaces the freshly resolved one — lists and the
 * sandbox shape alike. The prompt-layer fields (`userAllowedPaths` & co.) stay as
 * resolved: they feed a system prompt a resumed session does not re-read.
 *
 * Without such a snapshot (a new thread, or one founded before 0.2.113) the fresh
 * scope is returned unchanged.
 */
export function withSessionScope(
  scope: AgentExecutionScope,
  session: SessionConfigSnapshot | null,
): AgentExecutionScope {
  if (!session?.lockedConfig || !session.allowedPaths || !session.disallowedPaths) return scope;
  const pageRootDirs = session.pageRootDirs ?? scope.pageRootDirs;
  return {
    ...scope,
    allowedPaths: session.allowedPaths,
    disallowedPaths: session.disallowedPaths,
    pageRootDirs,
    claudeSandbox: {
      enabled: true,
      filesystem: {
        denyRead: session.disallowedPaths,
        denyWrite: [...session.disallowedPaths, ...pageRootDirs],
        allowWrite: session.allowedPaths,
      },
    },
  };
}

/**
 * 0.2.8 (C15): canonical form of a path list for the resume-lock comparison.
 *
 * `findResumeViolations` compares by `JSON.stringify`, i.e. order-sensitively. The
 * resolver's output order follows the config file's order, so merely reordering the same
 * entries in Settings would otherwise raise a bogus `RESUME_CONFIG_LOCKED`. Sorting +
 * deduping here makes the comparison a set comparison, which is what the scope actually
 * is. Apply to BOTH sides: the snapshot written on turn 1 and the current turn's scope.
 */
export function normalizeResumePathScope(paths: string[]): string[] {
  return [...new Set(paths)].sort();
}

/**
 * 0.2.79 — the whole scope of ONE adapter turn, in the shape `execute()` wants.
 *
 * `AgentExecutionScope` is the path half; the tool-group half comes from
 * `resolveAgentToolGroups`, and both read the same project config. A caller that
 * takes one and forgets the other is not "partly scoped" — the path gate is
 * `allowed.length || disallowed.length`, so an empty scope means
 * `bypassPermissions`, and a missing tool-group list means the full mutating
 * toolset. Bundling them is what stops that being a per-call decision.
 *
 * This is the shape crossing the plugin boundary (`MountContext.agentScope`),
 * so it holds RESULTS only — never the resolvers, which stay host-owned.
 */
export interface AgentTurnScope {
  allowedPaths: string[];
  disallowedPaths: string[];
  disallowedToolGroups: ToolGroup[];
  architectureConfig: { claude_sandbox: AgentExecutionScope['claudeSandbox'] };
}

/**
 * Both halves of a turn's scope, resolved together, from the same `cwd`.
 *
 * `planMode` is passed through to the tool-group resolver rather than assumed:
 * the library unions the plan-mode preset with whatever groups come back, so a
 * caller running plan-mode must say so here or the union is computed against the
 * wrong baseline.
 */
export function resolveAgentTurnScope(input: {
  cwd: string;
  roots: Root[];
  /** 2.1.89 (M62 `m62ctxreg`): the project's capability set, forwarded — see `ResolveAgentExecutionScopeInput.capabilities`. */
  capabilities: ReadonlySet<string> | undefined;
  planMode?: boolean;
}): AgentTurnScope {
  const scope = resolveAgentExecutionScope({ cwd: input.cwd, roots: input.roots, capabilities: input.capabilities });
  return {
    allowedPaths: scope.allowedPaths,
    disallowedPaths: scope.disallowedPaths,
    disallowedToolGroups: resolveAgentToolGroups({ cwd: input.cwd, planMode: input.planMode ?? false }),
    architectureConfig: { claude_sandbox: scope.claudeSandbox },
  };
}

/**
 * 2.1.89 (M05 `nn4361ab`): the turn's base (`cwd`) stands on its deny-list —
 * an entry equal to `cwd` or an ancestor of it. This is the state of a project
 * whose root kind with `agentDirectFs: nie` sits over the project directory
 * (dir `.`), or one whose user put the project itself in `agent.disallowedPaths`.
 *
 * The rule reads the deny-list, never the context type: whatever put the base
 * there, such a turn needs the HARD sandbox — only the OS sandbox covers the
 * native subagent, which inherits neither the posture nor the deny-groups.
 */
export function baseOnDenyList(disallowedPaths: readonly string[], cwd: string): boolean {
  const base = path.resolve(cwd);
  return disallowedPaths.some((entry) => {
    const rel = path.relative(path.resolve(cwd, entry), base);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

export { SANDBOX_REQUIRED_MESSAGE };

/**
 * 2.1.89 (M05 `lr7b5blv`) — the PRE-DISPATCH gate. A turn with its base on the
 * deny-list does not accept a degraded scope, so an architecture without native
 * sandbox support in its STATIC capability (`architectureCapabilities(arch).pathScope`)
 * is refused before `execute` — before the stream opens (`400 SANDBOX_REQUIRED`).
 *
 * Returns `null` when the turn may start. The static capability does not
 * guarantee a hard sandbox — its strength depends on the host — which is why
 * the in-turn gate (`isSandboxDegradationWarning`) exists beside this one.
 */
export function sandboxRequiredRefusal(
  architecture: Architecture,
  scope: { disallowedPaths: readonly string[] },
  cwd: string,
): { code: 'SANDBOX_REQUIRED'; message: string } | null {
  if (!baseOnDenyList(scope.disallowedPaths, cwd)) return null;
  if (architectureCapabilities(architecture).pathScope) return null;
  return {
    code: 'SANDBOX_REQUIRED',
    message: `${SANDBOX_REQUIRED_MESSAGE} The ${architecture} architecture has no native file sandbox.`,
  };
}

/**
 * 2.1.89 (M05 `lr7b5blv`) — the IN-TURN gate's trigger: the adapter's `warning`
 * that the filesystem scope fell from the hard sandbox to the soft one, or that
 * there is no sandbox at all.
 *
 * ASSUMPTION:dev-0893 — the library has no structured signal for it (the
 * runtime channel is a free-text `{ type: 'warning', message }`), so the
 * warning is recognised by what it talks about: the sandbox or the path/
 * filesystem scope (`claude-code`: "claude_sandbox.enabled was requested but
 * this host has no OS sandbox … path scope degraded hard→soft"; `gemini`:
 * "disallowedPaths cannot be enforced … the path gate is soft"). Other
 * warnings — an ignored execute param, a porous group combination, an SDK
 * version note — do not end the turn.
 */
const SANDBOX_TOPIC_PATTERN = /sandbox|path scope|filesystem scope|path gate|disallowedPaths/i;
/**
 * …and says the scope is lost: degraded, not enforceable, or no OS sandbox. A
 * warning that only mentions the sandbox (an ignored `claude_sandbox`
 * sub-option, say) or the porous-combination note ("NOT a filesystem
 * boundary") does not end the turn.
 */
const SANDBOX_LOSS_PATTERN = /degraded|cannot be enforced|unenforceable|not enforced|no OS sandbox/i;

export function isSandboxDegradationWarning(message: string): boolean {
  return SANDBOX_TOPIC_PATTERN.test(message) && SANDBOX_LOSS_PATTERN.test(message);
}

/**
 * The architecture every turn runs on. Named once (here, beside the gates) so
 * the pre-dispatch gates of the routes, the Settings badge (`GET /config`
 * `hardSandbox`) and `runAgentTurn`'s `createAdapter` ask the same one.
 */
export const TURN_ARCHITECTURE: Architecture = 'claude-code';
