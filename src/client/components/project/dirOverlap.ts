/**
 * Client mirror of the server's root-overlap rule (`validateRootDirs` in
 * `src/server/config.ts`). 2.1.8: overlap is measured on NAMESPACES — a root's
 * files minus every dot-segment subtree — against every registry root (user and
 * system) and the plugin dir. The namespace logic itself is shared
 * (`src/shared/root-kinds.ts`); the server re-validates on every PATCH.
 */
import { CODE_KIND_ADDRESSES, RESERVED_WRITE_TARGETS, namespacesOverlap } from '../../../shared/root-kinds.js';

/** A relative directory inside the project: not absolute, no `..` escape. */
export function isPathSafeRelative(dir: string): boolean {
  const v = dir.trim();
  if (v === '') return false;
  if (/^([A-Za-z]:[\\/]|[\\/])/.test(v)) return false;
  const norm = v.replace(/\\/g, '/');
  if (norm === '..' || norm.startsWith('../') || norm.includes('/../')) return false;
  return true;
}

/**
 * The fixed targets a user root may not overlap — the client side of the shared
 * `FIXED_COLLISION_TARGETS`: 2.2.20 (M01 `m01rootsval` pt 3, `dklcl4nf`) the
 * fixed directory of EVERY kind with source `code`, read from the enum
 * (`CODE_KIND_ADDRESSES`, `workflow` included), never from the roots one
 * project has — a dir at or under `.claude4spec/plans` is refused also in a
 * project without the subject `plans` — plus the plugin dir. Each with a label
 * for the error under the field.
 */
export const FIXED_TARGETS: ReadonlyArray<{ id: string; dir: string; label: string }> = [
  ...CODE_KIND_ADDRESSES.map((r) => ({ id: r.id, dir: r.dir, label: `the ${r.id} root (${r.dir})` })),
  ...RESERVED_WRITE_TARGETS.map((d) => ({ id: d, dir: d, label: 'the plugin directory' })),
];

/** Do two root namespaces overlap? Symmetric; dot-subtrees excluded both ways. */
export const rootsOverlap = namespacesOverlap;
