import path from 'node:path';
import { codeKindDeniedDirs, KIND_DECLARATIONS, PAGES_KIND, type RegistryRoot } from '../../shared/root-kinds.js';

/**
 * 0.1.90 (M05): resolve the chat agent's effective filesystem path scope for a turn.
 *
 * The implicit base — `cwd` ∪ (each `kind: pages` root's dir that lies outside `cwd`) — is what the
 * agent already sees by default. `cwd` itself is NOT returned in `allowedPaths`: the
 * agent-adapters library adds the base (`cwd`) on its own, so doubling it here would be
 * redundant. We DO add each root dir that sits outside `cwd`, because the library's base
 * is only `cwd`.
 *
 * 0.1.130: unconditional **implicit deny-set** over the C4S artifact dirs. 2.1.8: derived
 * from the ROOT REGISTRY — the dir of every root whose kind has `agentDirectFs = false`
 * (the `sources` roots included), never from config keys. 2.2.20 (M05 `nn4361ab`,
 * `lr7b5blv`): united with the FIXED dir of every kind with source `code` and
 * `agentDirectFs = false` ({@link codeKindDeniedDirs}, from the enum of `code` kinds) —
 * also of a kind whose root the project lacks (no subject), since the reservation of the
 * directory follows the kind; so the deny-set is never empty. These are folded into `disallowedPaths`
 * so the built-in FS channel (Read/Write/Edit/Glob/Grep + spawned Bash) can never hand-edit
 * artifacts; the only write path stays the in-process MCP CRUD servers, which run outside
 * the sandbox. There is no opt-out: precedence (deny > allow > base, enforced downstream)
 * means the artifact deny wins even over `config.agent.allowedPaths`. The same dirs are
 * also returned verbatim as `artifactDenyDirs` so the prompt can list them on their own
 * ALWAYS-DISALLOWED line, distinct from the user's configured `disallowedPaths`.
 *
 * Precedence is enforced downstream (deny > allow > base), by the library's native sandbox
 * for the hard layer and by the `<agent_path_scope>` prompt block for the soft layer. This
 * resolver's job is purely to (a) fold every root dir into the allow-list, (b) fold the
 * artifact deny-set into the deny-list, and (c) normalize every entry to an absolute path
 * (relative entries resolve against `cwd`), so only absolute paths reach `adapter.execute`.
 */
export interface ResolveAgentPathScopeInput {
  cwd: string;
  /**
   * 2.1.8: the root registry. `kind: pages` roots fold into the base allow-list; roots
   * whose kind has `agentDirectFs = false` form the implicit deny-set.
   */
  roots: readonly RegistryRoot[];
  allowedPaths: string[];
  disallowedPaths: string[];
}

export interface ResolvedAgentPathScope {
  allowedPaths: string[];
  disallowedPaths: string[];
  /**
   * 0.1.130: the implicit artifact deny-set (absolute), a subset of `disallowedPaths`. The
   * prompt renders these on the unconditional ALWAYS-DISALLOWED line; the sandbox receives
   * the union with the user's `disallowedPaths` via `disallowedPaths` above.
   */
  artifactDenyDirs: string[];
  /**
   * 0.2.13 item 28: the page roots (absolute), for a WRITE-ONLY block.
   *
   * Deliberately NOT a subset of `disallowedPaths`, and that is the whole point of it
   * being a separate field. `disallowedPaths` is handed to the sandbox as both `denyRead`
   * and `denyWrite`, which is right for an artifact dir — an MCP tool serves every read of
   * one — and wrong for a page: there is no operation that hands back raw page markdown for
   * a `Grep`-style sweep, and the M05 prompt instructs exactly such a sweep. So the roots
   * stay in the allow base, readable, and only the WRITE channel is closed, in
   * `agent-execution-scope.ts`.
   */
  pageRootDirs: string[];
}

function toAbs(cwd: string, p: string): string {
  return path.resolve(cwd, p); // absolute `p` is returned as-is (normalized) by path.resolve
}

/** True when `child` is the same as or nested under `parent` (both absolute). */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function dedupe(paths: string[]): string[] {
  return [...new Set(paths)];
}

export function resolveAgentPathScope(input: ResolveAgentPathScopeInput): ResolvedAgentPathScope {
  const cwdAbs = path.resolve(input.cwd);

  // Base extras: each root dir only when it falls outside cwd (inside-cwd is already
  // covered by the library's implicit `cwd` base). cwd itself is intentionally NOT added.
  const pageRoots = input.roots.filter((r) => r.kind === PAGES_KIND);
  const baseExtras = pageRoots
    .map((r) => toAbs(cwdAbs, r.dir))
    .filter((rootAbs) => !isInside(cwdAbs, rootAbs));

  // Implicit deny-set: every PRESENT registry root whose kind has `agentDirectFs = false`
  // (in registry order) ∪ the fixed dir of every `code` kind with `agentDirectFs = false`
  // (2.2.20, enum order) — absolute, deduped.
  const artifactDenyDirs = dedupe([
    ...input.roots.filter((r) => !KIND_DECLARATIONS[r.kind].flags.agentDirectFs).map((r) => toAbs(cwdAbs, r.dir)),
    ...codeKindDeniedDirs().map((d) => toAbs(cwdAbs, d)),
  ]);

  // 0.2.13 item 28: EVERY page root, whether or not it falls inside cwd — unlike
  // `baseExtras`, which only needs the ones outside. A root under cwd is the common case
  // and is precisely the one the write block has to name, since cwd itself is writable.
  const pageRootDirs = dedupe(pageRoots.map((r) => toAbs(cwdAbs, r.dir)));

  const allowedPaths = dedupe([...baseExtras, ...input.allowedPaths.map((p) => toAbs(cwdAbs, p))]);
  // Deny = implicit artifact deny-set ∪ user disallowedPaths. Precedence (deny > allow) is
  // enforced downstream, so an artifact dir also present in `allowedPaths` still ends denied.
  const disallowedPaths = dedupe([
    ...artifactDenyDirs,
    ...input.disallowedPaths.map((p) => toAbs(cwdAbs, p)),
  ]);

  return { allowedPaths, disallowedPaths, artifactDenyDirs, pageRootDirs };
}
