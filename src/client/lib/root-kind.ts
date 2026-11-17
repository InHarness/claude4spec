import { PAGES_KIND, registryRootKindOf, type RootKind, type SystemRootKind } from '../../shared/root-kinds.js';
import type { Root } from '../../shared/types.js';

/**
 * 2.1.89 — the client's mirror of the project's root registry, for the pure
 * consumers that classify a root by its KIND (`previewFileTypeOf`, the page
 * editor's layers, the `file:changed` routing). It is what the server says
 * about the project: its user roots (`config.roots[]`, kind `pages`) and its
 * `capabilities` (which capability-gated code roots exist — `sources` only
 * with `code-root`, M62 `61fgtw04`). Set from every `['config']` read
 * (`useConfig`); until the first read, only the always-registered system roots
 * are known. A root's kind is therefore never inferred from its id alone: a
 * user root `sources` in a project without `code-root` is `pages`.
 */
let userRoots: readonly Root[] = [];
let capabilities: ReadonlySet<string> | undefined;

export function setProjectRegistry(roots: readonly Root[] | undefined, caps: readonly string[] | null | undefined): void {
  userRoots = roots ?? [];
  capabilities = caps ? new Set(caps) : undefined;
}

/** The kind of `rootId` in the project's registry; `pages` for an id it does not hold. */
export function rootKindOf(rootId: string): RootKind {
  return registryRootKindOf(rootId, userRoots, capabilities) ?? PAGES_KIND;
}

/** The kind of `rootId` when it is a code-source (system) root of the project, else `undefined`. */
export function systemRootKindOfProject(rootId: string): SystemRootKind | undefined {
  const kind = rootKindOf(rootId);
  return kind === PAGES_KIND ? undefined : kind;
}
