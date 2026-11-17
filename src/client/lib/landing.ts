import type { PageNode } from '../../shared/types.js';
import type { Root } from '../../shared/types.js';
import { firstLeaf, pathExistsInTree } from '../../shared/page-files.js';
import { kindHasFacade, registryList } from '../../shared/root-kinds.js';

export { firstLeaf, pathExistsInTree };

/** M02: a remembered `{ rootId, path }` pointer, persisted at `c4s:m02:last-page`. */
export interface LastPage {
  rootId: string;
  path: string;
}

/** Root-level (non-recursive) `index.md`/`index.mdx` lookup, case-insensitive; `.md` beats `.mdx`. */
export function findRootIndexFile(nodes: PageNode[]): PageNode | null {
  let mdx: PageNode | null = null;
  for (const n of nodes) {
    if (n.type !== 'file') continue;
    const lower = n.name.toLowerCase();
    if (lower === 'index.md') return n;
    if (lower === 'index.mdx' && !mdx) mdx = n;
  }
  return mdx;
}

/** Root-level (non-recursive) `SKILL.md` lookup, case-insensitive. */
export function findRootSkillFile(nodes: PageNode[]): PageNode | null {
  for (const n of nodes) {
    if (n.type === 'file' && n.name.toLowerCase() === 'skill.md') return n;
  }
  return null;
}

/**
 * First-match-wins landing chain: remembered page → index.md/mdx → SKILL.md → first tree file.
 * `null` means an empty tree — caller renders `EmptyState`. A stale remembered page (its id no
 * longer names a root with a facade, or path gone from its tree) falls through silently, no error.
 */
export function resolveLandingTarget(input: {
  lastPage: LastPage | null;
  roots: Root[];
  pagesTree: PageNode[];
  lastPageTree: PageNode[];
  /**
   * 2.1.89 — the project's capabilities (`GET /api/config`); absent = an older
   * server, the full chain. With them, the registry checked in step 1 is the
   * project's own (the `sources` root with `code-root`), and without `pages`
   * the chain has two steps: the remembered file of a root with a facade, else
   * `null` — the `no-pages` state (ui-view `home-redirect-empty-state`).
   */
  capabilities?: readonly string[];
}): LastPage | null {
  const { lastPage, roots, pagesTree, lastPageTree, capabilities } = input;
  const capabilitySet = capabilities ? new Set(capabilities) : undefined;

  if (lastPage) {
    // 0.2.101: a remembered page under an identifier a rename retired fails this
    // check exactly like one under a deleted root — the old id is not an alias of
    // the new one, so the landing falls through to the base root below.
    // 2.1.9 (M02 `4dcvgivu`): the id must still name a root WITH A FACADE in the
    // registry (the user roots plus any system root whose kind's `sidebar` is not
    // `hidden`) — a `hidden` system root (`plans`, …) is never a landing.
    const rootExists = registryList(roots, capabilitySet).some((r) => r.id === lastPage.rootId && kindHasFacade(r.kind));
    if (rootExists && pathExistsInTree(lastPageTree, lastPage.path)) {
      return lastPage;
    }
  }

  // 2.1.89 (L19, `9xaljfem`): a project without `pages` has no base root and no
  // page to fall back on — the remembered file was the only step.
  if (capabilitySet && !capabilitySet.has('pages')) return null;

  // Per-directory behavior is gated on Root flags, never a hardcoded id (src/shared/types.ts).
  // 0.2.101: no `'pages'` fallback — without a base root there is no landing.
  const builtinRootId = roots.find((r) => r.builtin)?.id;
  if (!builtinRootId) return null;

  const indexFile = findRootIndexFile(pagesTree);
  if (indexFile) return { rootId: builtinRootId, path: indexFile.path };

  const skillFile = findRootSkillFile(pagesTree);
  if (skillFile) return { rootId: builtinRootId, path: skillFile.path };

  const first = firstLeaf(pagesTree);
  if (first) return { rootId: builtinRootId, path: first.path };

  return null;
}
