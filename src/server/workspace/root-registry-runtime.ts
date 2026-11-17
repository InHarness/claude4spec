import fs from 'node:fs';
import type { Root } from '../../shared/types.js';
import {
  BASE_REACTION_ID,
  SIDEBAR_REDUCER_ID,
  kindDeclaration,
  kindHasFacade,
  kindHasMarkdown,
  kindIsWritable,
  sidebarReducerOf,
  type RootKind,
} from '../../shared/root-kinds.js';
import { isMarkdownPath } from '../../shared/page-files.js';
import { PagesService } from '../services/pages.js';
import { MarkdownFileStore } from '../services/markdown-file-store.js';
import { StaticHtmlService } from '../services/static-html.js';
import { FileSerializer } from '../services/file-serializer.js';
import {
  ARTIFACT_KIND_OF_ROOT_KIND,
  type ArtifactKind,
  type ArtifactRootKind,
} from '../services/artifact-registry.js';
import { sourceNameFor, boundWriter, type SelfWriteMarker } from '../fs/sources.js';
import { validateKindRequirements, type ReactionBinder } from '../fs/reactions.js';
import type { ScopedWatchRegistrar } from '../fs/watcher.js';
import { isExcludedSubtree } from '../fs/watch-ignore.js';
import { RecordStore, RecordPathError } from '../fs/record-store.js';
import { markdownAdapter, type MarkdownRecord } from '../fs/record-adapters.js';
import { rootDirAbs, type RegistryRoot, type RootRegistry } from '../roots/registry.js';
import { GITIGNORE_EXCLUSION, namespaceExclusions, type RootNamespace } from '../roots/namespace.js';

/**
 * 2.1.8 — the build hook of the L13 implementor (M02), run by M31 while a
 * `ProjectContext` is built: one loop over the ROOT REGISTRY (user roots of kind
 * `pages` from `config.roots[]` + the system roots registered in code).
 *
 * Split in two calls because mount → bind is a contract per source and the
 * reactions' services are built in between:
 *   - `mountRegistryRoots` — per root: the kind's requirements (a violation
 *     stops the build, checked before the root mounts anything), (1) the dir +
 *     its M40 source, (2) the root's file store — a `MarkdownFileStore`
 *     primitive for every kind whose file map has a markdown entry, wrapped by
 *     the `PagesService` facade for every kind whose `sidebar` is not `hidden`
 *     (2.1.9 — a "root with a facade"; before, kind `pages` only);
 *   - `bindRegistryReactions` — per root: the reactions its kind selects, plus
 *     the base `m02-file-changed`, plus `m02-sidebar-reducer` where the kind's
 *     `sidebar` declares a reducer.
 *
 * Every mount and binding lives in the context's watch scope, so the context's
 * dispose (`w.dispose()`) takes the sources and bindings of every registry root
 * down with it; a `roots[]` change invalidates the context and the rebuild runs
 * this hook again (then the boot `indexAll()` passes).
 */

/**
 * A root WITH A FACADE — any kind whose `sidebar` is not `hidden` — the
 * `PagesService` facade over its markdown store. These runtimes are what the page
 * routes and the page write operations resolve `rootId` against.
 */
export interface RootRuntime {
  /** The root's record: the full `config.roots[]` entry for a user root, the registry entry's four fields for a code root. */
  root: Root;
  kind: RootKind;
  pages: PagesService;
  staticHtml: StaticHtmlService;
  source: string;
  writer: SelfWriteMarker;
  serializer: FileSerializer;
}

/** A system root of kind plans/briefs/patches — the bare markdown store, no facade. */
export interface ArtifactMount {
  kind: ArtifactKind;
  rootId: string;
  store: MarkdownFileStore;
  source: string;
  writer: SelfWriteMarker;
  serializer: FileSerializer;
}

export interface MountedRegistry {
  /** One per root with a facade (kind `sidebar` ≠ `hidden`), in registry order. */
  rootRuntimes: RootRuntime[];
  artifactMounts: Map<ArtifactKind, ArtifactMount>;
  /** Every registry root → its mounted M40 source. */
  sourceByRootId: Map<string, string>;
  /** Every root with markdown entries → its `MarkdownFileStore` primitive. */
  storeByRootId: Map<string, MarkdownFileStore>;
  writerByRootId: Map<string, SelfWriteMarker>;
  serializerByRootId: Map<string, FileSerializer>;
  /**
   * 2.1.89 — every registry root → its namespace (`namespaceExclusions(kind,
   * root)`) and the mount that observes it, so a `.gitignore` change of a root
   * whose kind's exclusions list `.gitignore` can re-compute it and re-mount.
   */
  namespaceByRootId: Map<string, RootNamespaceMount>;
}

/** A registry root's namespace and its M40 mount (see {@link MountedRegistry.namespaceByRootId}). */
export interface RootNamespaceMount {
  namespace: RootNamespace;
  /** The scope the source is mounted in. */
  w: ScopedWatchRegistrar;
  /** `mountSource({ source, dir, exclude })` of this root — run again by the re-mount. */
  mount(): void;
}

/** Subscription id of the `.gitignore` watch that re-mounts a root (not a reaction of the catalogue). */
export const NAMESPACE_REMOUNT_ID = 'm02-namespace-remount';

/**
 * One M42 record store per markdown mount.
 *
 * The store is bound to `(scope, source)` — the scope comes from the registrar
 * the mount owner already holds — so its path mutex and its suppression tokens
 * are per project, and two projects sharing a `relPath` never mask each other.
 *
 * The path rule is the source's, not the primitive's: only `.md` / `.mdx` are
 * records here, and anything else is refused in step 1 as an addressing error
 * rather than serialized and written.
 */
function markdownRecordStore(
  registrar: ScopedWatchRegistrar,
  source: string,
  dir: string,
): RecordStore<MarkdownRecord> {
  return new RecordStore<MarkdownRecord>({
    registrar,
    source,
    dir,
    adapter: markdownAdapter,
    validatePath: (relPath) => {
      if (!isMarkdownPath(relPath)) throw new RecordPathError(`only .md / .mdx paths allowed: ${relPath}`);
    },
  });
}

/**
 * Steps 1–3 of the loop. `userRoots` are the effective `config.roots[]` entries
 * (the facade keeps the full user-root record, extra properties included).
 */
export async function mountRegistryRoots(opts: {
  cwd: string;
  registry: RootRegistry;
  userRoots: readonly Root[];
  w: ScopedWatchRegistrar;
}): Promise<MountedRegistry> {
  const { cwd, registry, userRoots, w } = opts;
  const out: MountedRegistry = {
    rootRuntimes: [],
    artifactMounts: new Map(),
    sourceByRootId: new Map(),
    storeByRootId: new Map(),
    writerByRootId: new Map(),
    serializerByRootId: new Map(),
    namespaceByRootId: new Map(),
  };
  for (const root of registry.list()) {
    // The acceptance requirements of the reactions the kind selects come first:
    // a violation throws out of the build before this root mounts anything.
    validateKindRequirements(kindDeclaration(root.kind));
    // 1. observation of the root's dir.
    const source = sourceNameFor(root);
    const abs = rootDirAbs(cwd, root);
    // A dir missing at mount time is observed as empty — mkdir before the mount.
    await fs.promises.mkdir(abs, { recursive: true });
    // 2.1.60 — the owner declares the excluded subtrees: everything outside the
    // root's namespace (M02 `l13model0`). 2.1.89: `namespaceExclusions(kind,
    // root)` — the kind's exclusions (+ the root's `.gitignore`), or the dot
    // rule; a dot-rule kind keeps the heavy dirs on top (ASSUMPTION:dev-0001).
    const namespace = namespaceExclusions(kindDeclaration(root.kind), root, cwd);
    const exclude =
      kindDeclaration(root.kind).exclusions === undefined
        ? isExcludedSubtree
        : // The path's own kind decides a directory-only pattern (`build/`), as
          // in the tree and the walker; a raw event's path of unknown kind is
          // asked as a file first and again once probed.
          (relPath: string, isDir?: boolean) => namespace.excludes(relPath, isDir ?? false);
    const mount = () => w.mountSource({ source, dir: abs, exclude });
    mount();
    out.sourceByRootId.set(root.id, source);
    out.namespaceByRootId.set(root.id, { namespace, w, mount });

    // 2. the root's file store: the primitive for every kind with markdown
    //    entries; the facade on top of it for every kind whose `sidebar` is not
    //    `hidden` — gated on the kind's declaration, never on the kind's name.
    //    2.1.89 (M02 `m02multidir`): a kind with a facade gets one also without
    //    a markdown entry (so the store too), and with `zapis = nie` the facade
    //    is read-only.
    const hasMarkdown = kindHasMarkdown(root.kind);
    const hasFacade = kindHasFacade(root.kind);
    if (hasMarkdown || hasFacade) {
      const store = new MarkdownFileStore({
        cwd,
        rootId: root.id,
        dir: root.dir,
        kind: root.kind,
        exclude: (relPath, isDir) => namespace.excludes(relPath, isDir),
      });
      store.records = markdownRecordStore(w, source, store.root);
      const writer = boundWriter(w, source);
      const serializer = new FileSerializer(store);
      out.storeByRootId.set(root.id, store);
      out.writerByRootId.set(root.id, writer);
      out.serializerByRootId.set(root.id, serializer);
      if (hasFacade) {
        const record = rootRecordOf(root, userRoots);
        out.rootRuntimes.push({
          root: record,
          kind: root.kind,
          pages: new PagesService({ root: record, store, readOnly: !kindIsWritable(root.kind) }),
          staticHtml: new StaticHtmlService(cwd, root.dir),
          source,
          writer,
          serializer,
        });
      }
      const artifactKind = ARTIFACT_KIND_OF_ROOT_KIND[root.kind as ArtifactRootKind] as ArtifactKind | undefined;
      if (artifactKind) {
        out.artifactMounts.set(artifactKind, { kind: artifactKind, rootId: root.id, store, source, writer, serializer });
      }
    }
  }
  return out;
}

/**
 * The record a facade keeps for its root: the user root's own `config.roots[]`
 * entry (extra properties included) when the root comes from the configuration,
 * otherwise the registry entry's four fields.
 */
function rootRecordOf(root: RegistryRoot, userRoots: readonly Root[]): Root {
  if (kindDeclaration(root.kind).source === 'config') {
    const userRoot = userRoots.find((r) => r.id === root.id);
    if (userRoot) return userRoot;
  }
  return { id: root.id, name: root.name, dir: root.dir, builtin: root.builtin };
}

/**
 * Step 4: bind the reactions each root's KIND selected, plus the base
 * `m02-file-changed` (bound on every root; no kind opts out). Step 5 (2.1.9):
 * where the kind's `sidebar` declares a reducer, bind `m02-sidebar-reducer` on
 * the root's source too — with no glob of its own at M40 (the binding narrows to
 * the kind's file map like every binding); the reducer's glob is applied by the
 * reaction itself. Explicit iteration of the registry — there are no wildcards
 * on `source`. Each binding carries the registry entry's id as the reaction's
 * input. An unknown reaction id or an unmounted source throws (fail-fast).
 */
export function bindRegistryReactions<C>(
  registry: RootRegistry,
  sourceByRootId: ReadonlyMap<string, string>,
  binder: Pick<ReactionBinder<C>, 'bindReaction'>,
  namespaceByRootId?: ReadonlyMap<string, RootNamespaceMount>,
): void {
  for (const root of registry.list()) {
    const source = sourceByRootId.get(root.id);
    if (!source) throw new Error(`[l13] registry root '${root.id}' has no mounted source`);
    bindRoot(root, source, binder, namespaceByRootId?.get(root.id));
  }
}

function bindRoot<C>(
  root: RegistryRoot,
  source: string,
  binder: Pick<ReactionBinder<C>, 'bindReaction'>,
  ns: RootNamespaceMount | undefined,
): void {
  const input = { rootId: root.id };
  for (const id of kindDeclaration(root.kind).reactions) binder.bindReaction(id, source, root.kind, input);
  binder.bindReaction(BASE_REACTION_ID, source, root.kind, input);
  if (sidebarReducerOf(root.kind)) binder.bindReaction(SIDEBAR_REDUCER_ID, source, root.kind, input);
  // 2.1.89 (snippet `page-root-runtime-construction`) — a change of the root's
  // `.gitignore`, when the kind's exclusions list it, re-computes the namespace
  // and re-mounts the source (unmountSource + mountSource); the re-mount drops
  // the source's subscriptions, so the root is bound again.
  if (ns?.namespace.followsGitignore) {
    const onGitignore = () => {
      // Out of the dispatch that delivered the event: the re-mount closes this mount.
      setImmediate(() => {
        // A watch failure is logged, never fatal (as DirWatch's onError).
        remountRootNamespace(root, source, binder, ns).catch((err: unknown) =>
          console.error('[m02] namespace remount failed:', err),
        );
      });
    };
    ns.w.subscribe(
      source,
      { onChange: onGitignore, onUnlink: onGitignore },
      { id: NAMESPACE_REMOUNT_ID, phase: 'reload', filter: GITIGNORE_EXCLUSION },
    );
  }
}

/**
 * The `.gitignore` re-mount of one root: re-read the namespace; when it changed,
 * `unmountSource` + `mountSource` with the new exclusions and bind the root
 * again. Returns whether it re-mounted. A source no longer mounted (the context
 * was disposed meanwhile) is left alone.
 */
export async function remountRootNamespace<C>(
  root: RegistryRoot,
  source: string,
  binder: Pick<ReactionBinder<C>, 'bindReaction'>,
  ns: RootNamespaceMount,
): Promise<boolean> {
  if (!ns.w.isMounted(source)) return false;
  if (!ns.namespace.reload()) return false;
  // No await between the check and the new mount: `unmountSource` does its
  // work synchronously, so a dispose cannot slip in between and leave a new
  // watch mounted in a dead scope. ASSUMPTION:dev-0903 — no rescan: paths that
  // enter or leave the namespace get no event; the tree is re-computed on read.
  const unmounted = ns.w.unmountSource(source);
  ns.mount();
  bindRoot(root, source, binder, ns);
  await unmounted;
  return true;
}
