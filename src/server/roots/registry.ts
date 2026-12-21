/**
 * 2.1.8 — the root registry (M02 is its implementor).
 *
 * `list()` is `config.roots[]` — 2.1.169: each entry of the kind its own `kind`
 * field names (`pages` or `sources`) — followed by the system roots registered
 * in code (2.2.20: at most one per kind with source `code`, and only for a kind
 * whose subject the project has). Every per-file behaviour is gated on a root's KIND or on
 * a flag of that kind — never on a directory and never on an identifier:
 *  - the base root is recognised only by `builtin`;
 *  - a system root only by `kind`;
 *  - no module reads a directory from a config key or keeps its own dir list.
 */
import path from 'node:path';
import type { FacadeRoot, Root } from '../../shared/types.js';
import {
  KIND_DECLARATIONS,
  PAGES_KIND,
  fileMapEntryOf,
  kindHasFacade,
  registryList,
  type FileMapEntry,
  type KindFlags,
  type RegistryRoot,
  type RootKind,
  type SystemRootKind,
} from '../../shared/root-kinds.js';

import { assertHostRootKindSubjects } from './kind-subjects.js';

export type { RegistryRoot, RootKind, SystemRootKind } from '../../shared/root-kinds.js';

export class RootRegistry {
  private readonly roots: readonly RegistryRoot[];
  private readonly byId: ReadonlyMap<string, RegistryRoot>;

  /**
   * 2.2.20 (brief §1.1, M02 `l13model0`) — `capabilities` is the project's
   * Capability Model (the type's subjects plus every `inEveryType` subject),
   * read once here and fixed for the registry's life: a kind with source `code`
   * gets its root only when its `subject` is in it; a `code` kind whose subject
   * the project lacks has NO entry — it is absent from `list()`, `codeRoots()`,
   * `withFlag(...)` and every other set computed here. Omitted (no project:
   * tools, tests), the registry holds the `SYSTEM_ROOTS` (see
   * `registryList`). 2.2.8 (brief §1.3): registration fails on a kind whose
   * `subject` is missing, undeclared or shared with another kind
   * (`ROOT_REGISTRY_INVALID`) — the subject registry serves only that check,
   * never the presence of a root.
   */
  constructor(userRoots: readonly Root[], opts: { capabilities?: ReadonlySet<string> } = {}) {
    assertHostRootKindSubjects();
    this.roots = registryList(userRoots, opts.capabilities);
    this.byId = new Map(this.roots.map((r) => [r.id, r]));
  }

  /** Every root: user roots in `roots[]` order, then the system roots. */
  list(): readonly RegistryRoot[] {
    return this.roots;
  }

  get(id: string): RegistryRoot | undefined {
    return this.byId.get(id);
  }

  /** Roots of one kind, in registry order. */
  byKind(kind: RootKind): RegistryRoot[] {
    return this.roots.filter((r) => r.kind === kind);
  }

  /**
   * The user roots (`kind: pages`) — the spaces agent discovery addresses
   * (`list_pages`, `get_page`, `search_pages`, `overview`).
   */
  pages(): RegistryRoot[] {
    return this.byKind(PAGES_KIND);
  }

  /**
   * 2.1.9 — the roots WITH A FACADE: every root whose kind's `sidebar` is not
   * `hidden` (M02 `m02multidir`), in registry order. These — and only these —
   * are what the page routes `/api/pages/:rootId/*` and the page write
   * operations address; agent discovery stays on {@link pages}.
   */
  facades(): RegistryRoot[] {
    return this.roots.filter((r) => kindHasFacade(r.kind));
  }

  /**
   * 2.1.9 — the roots of kinds with source `code` (the system roots) PRESENT in
   * this registry, in registry order. 2.2.20: a `code` kind without its subject
   * is not among them; its fixed address lives in `CODE_KIND_ADDRESSES`.
   */
  codeRoots(): RegistryRoot[] {
    return this.roots.filter((r) => KIND_DECLARATIONS[r.kind].source === 'code');
  }

  /**
   * The single root of a system kind. 2.2.20: throws for a `code` kind absent
   * from the registry (its subject is not in the project's Capability Model) —
   * a caller for which the kind may be absent asks `byKind(kind)[0]` instead.
   */
  system(kind: SystemRootKind): RegistryRoot {
    const root = this.roots.find((r) => r.kind === kind);
    if (!root) throw new Error(`root registry: no root of kind '${kind}'`);
    return root;
  }

  /** The base root — the `pages` root carrying `builtin: true`. */
  builtin(): RegistryRoot {
    const root = this.roots.find((r) => r.builtin);
    if (!root) throw new Error('root registry: no root carries builtin: true');
    return root;
  }

  /** Roots whose kind carries the given flag value. */
  withFlag(flag: keyof KindFlags, value = true): RegistryRoot[] {
    return this.roots.filter((r) => KIND_DECLARATIONS[r.kind].flags[flag] === value);
  }

  /**
   * 2.1.9 — the roots of kinds other than `pages` that belong to the reference
   * graph (`references = yes`, markdown entries) — what agent discovery's
   * reference sweeps (`find_references`, `check_consistency`) read beside the
   * page roots, without making them addressable. Today: `skills` (M52).
   */
  referenceOnly(): Array<{ root: FacadeRoot; kind: RootKind }> {
    return this.roots
      .filter(
        (r) =>
          r.kind !== PAGES_KIND &&
          KIND_DECLARATIONS[r.kind].flags.references &&
          KIND_DECLARATIONS[r.kind].fileMap.some((e) => e.format === 'markdown'),
      )
      // A code-source root's record: no `kind` of its own — the registry's kind
      // sits beside it, outside the user-root kinds of `config.roots[]`.
      .map((r) => ({ root: { id: r.id, name: r.name, dir: r.dir, builtin: r.builtin }, kind: r.kind }));
  }

  /**
   * 2.1.102 (M02 `m02l13001`) — the WHOLE file-map entry a root-relative path of
   * root `rootId` falls under: format, change contract (with its `nagłówek w osi
   * wersji` subfield) and version track. First match wins. `undefined` for a
   * root the registry does not hold or a path outside the kind's map. The version
   * write takes the file's axis from here, not from the root's id or kind.
   */
  fileMapEntry(rootId: string, relPath: string): FileMapEntry | undefined {
    const root = this.byId.get(rootId);
    return root ? fileMapEntryOf(root.kind, relPath) : undefined;
  }

  /** Roots whose kind selects the reaction. */
  selecting(reactionId: string): RegistryRoot[] {
    return this.roots.filter((r) => KIND_DECLARATIONS[r.kind].reactions.includes(reactionId));
  }
}

/** Absolute dir of a registry root. */
export function rootDirAbs(cwd: string, root: Pick<RegistryRoot, 'dir'>): string {
  return path.resolve(cwd, root.dir);
}
