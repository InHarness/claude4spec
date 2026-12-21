import fs from 'node:fs';
import type { FacadeRoot, Root } from '../../shared/types.js';
import {
  BASE_REACTION_ID,
  SIDEBAR_REDUCER_ID,
  codeKindAddress,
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
import type { FileVersionService } from '../services/file-version.js';
import {
  ARTIFACT_KIND_OF_ROOT_KIND,
  ARTIFACT_ROOT_KIND,
  type ArtifactKind,
  type ArtifactRootKind,
} from '../services/chat-artifacts.js';
import { sourceNameFor, boundWriter, NULL_WRITER, type SelfWriteMarker } from '../fs/sources.js';
import { validateKindRequirements, type ReactionBinder } from '../fs/reactions.js';
import type { ScopedWatchRegistrar } from '../fs/watcher.js';
import { isExcludedSubtree } from '../fs/watch-ignore.js';
import { RecordStore, RecordPathError } from '../fs/record-store.js';
import { bytesAdapter, markdownAdapter, type MarkdownRecord } from '../fs/record-adapters.js';
import { rootDirAbs, type RegistryRoot, type RootRegistry } from '../roots/registry.js';
import { GITIGNORE_EXCLUSION, namespaceExclusions, type RootNamespace } from '../roots/namespace.js';
import { WORKFLOW_RUNS_KIND } from '../../shared/workflow-runs.js';
import { workflowRunFileAdapter, type WorkflowRunFileStore } from '../workflows/run-file.js';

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
  /** The root's record: the full `config.roots[]` entry for a user root, the registry entry's `id`, `name`, `dir`, `builtin` for a code root (its kind is {@link kind}). */
  root: FacadeRoot;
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
  /**
   * Every root of kind `sources` → its M42 record store with the byte adapter,
   * bound to the context's registrar, and the root's namespace membership
   * (M65 `gxaj90pk`, `tu6rcgy4`): the store through which the code write tools
   * of a `brief_implementation` thread write.
   */
  byteStoreByRootId: Map<string, ByteRecordMount>;
  /**
   * 2.1.134 — every root of kind `workflow-runs` → its M42 record store with
   * the json format, bound to the context's registrar and the root's source
   * (M66 `vhzwphy5`, `0funew1v`): the primitive through which the loop alone
   * writes the run file, so its change reaches the interface as `file:changed`
   * with the origin `server`.
   */
  runFileStoreByRootId: Map<string, WorkflowRunFileStore>;
}

/**
 * The record store of a root of kind `sources` (M65 `vxbpjfo3`, `gxaj90pk`):
 * the byte adapter over the root's dir and source, plus the question a write
 * asks on EVERY call — does this path belong to the root's namespace now? A
 * file outside it (one matching the root's `.gitignore`) is written without
 * the reaction chain: an event about a file the interface does not show has
 * no receiver.
 */
export interface ByteRecordMount {
  store: RecordStore<Buffer, Buffer>;
  /** True when `relPath` (a file, root-relative, posix) lies in the root's current namespace. */
  inNamespace(relPath: string): boolean;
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
 * The byte record store of a `sources` root (M42 `m38c6f3u`): files of any
 * format, hashed over their bytes as the code reads hash them. No path rule of
 * its own — the code write tools check scope and exclusions before they hand a
 * path over (M65 `vxbpjfo3`).
 */
function byteRecordStore(registrar: ScopedWatchRegistrar, source: string, dir: string): RecordStore<Buffer, Buffer> {
  return new RecordStore<Buffer, Buffer>({ registrar, source, dir, adapter: bytesAdapter });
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
    byteStoreByRootId: new Map(),
    runFileStoreByRootId: new Map(),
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
    // M65 `gxaj90pk`: the code write tools address the root of kind `sources`
    // through the primitive, bound to this context's registrar and the root's
    // source. Membership is asked of the namespace at write time, so a
    // `.gitignore` re-mount is seen by the next write.
    if (root.kind === 'sources') {
      out.byteStoreByRootId.set(root.id, {
        store: byteRecordStore(w, source, abs),
        inNamespace: (relPath) => !namespace.excludes(relPath, false),
      });
    }
    // M66 `vhzwphy5`, `0funew1v`: the loop writes the run file through the
    // primitive, bound to this context's registrar and the root's source — by
    // the root's kind, never its id.
    if (root.kind === WORKFLOW_RUNS_KIND) {
      out.runFileStoreByRootId.set(
        root.id,
        new RecordStore({ registrar: w, source, dir: abs, adapter: workflowRunFileAdapter }),
      );
    }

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
 * 2.2.20 (M02 `m02multidir`, M36 `m36wire01`) — the capture serializers: one
 * per registry root whose kind selects `m17-capture` and which has a markdown
 * store. Only these roots feed the shared `FileVersionService` through capture
 * (and its initial sync): the roots of kind `pages` and the system roots
 * `plans` / `briefs` / `patches` PRESENT in the registry — a kind whose subject
 * the project lacks has no entry, so no serializer here and no `file_version`
 * row. The `assignToRelease()` filter is a separate list — the roots of kind
 * `pages` (`registry.pages()`) — so the system roots never enter a release.
 */
export function captureSerializersOf(
  registry: RootRegistry,
  serializerByRootId: ReadonlyMap<string, FileSerializer>,
): Map<string, FileSerializer> {
  return new Map(
    registry
      .selecting('m17-capture')
      .filter((r) => serializerByRootId.has(r.id))
      .map((r): [string, FileSerializer] => [r.id, serializerByRootId.get(r.id)!]),
  );
}

/**
 * The artifact services' file side for one kind: the mounted system root when
 * the kind is present, otherwise a DETACHED one (see {@link artifactServiceSide}).
 */
export interface ArtifactServiceSide {
  mount: ArtifactMount;
  /** The version port the kind's service writes and reads `file_version` through. */
  pageVersions: FileVersionService;
  /** True when the kind's root is in the registry (`artifactMounts`). */
  present: boolean;
}

/**
 * 2.2.20 (M02 `m02multidir`, M36 `m36wire01`, brief §1.7) — the file side of
 * an artifact service. A present kind gets its registry mount and the shared
 * `FileVersionService`. The services of an ABSENT kind are still constructed
 * (their routes and tools are gated by `artifactKindsInProject`), so the kind
 * gets a detached store over its fixed address that is a part of nothing: no
 * mkdir, no M40 source, no record store (`records = null`), no writer, outside
 * `artifactMounts` and `storeByRootId` — so no capture, no initial sync, no
 * frontmatter indexer, no reactions — and a version port that REFUSES every
 * call, so even a stray service call records no `file_version` row under the
 * absent root's id.
 */
export function artifactServiceSide(
  cwd: string,
  kind: ArtifactKind,
  artifactMounts: ReadonlyMap<ArtifactKind, ArtifactMount>,
  pageVersions: FileVersionService,
): ArtifactServiceSide {
  const mount = artifactMounts.get(kind);
  if (mount) return { mount, pageVersions, present: true };
  const rootKind = ARTIFACT_ROOT_KIND[kind];
  const address = codeKindAddress(rootKind);
  const store = new MarkdownFileStore({ cwd, rootId: address.id, dir: address.dir, kind: rootKind });
  return {
    mount: { kind, rootId: address.id, store, source: '', writer: NULL_WRITER, serializer: new FileSerializer(store) },
    pageVersions: absentKindVersions(kind),
    present: false,
  };
}

/** The error of the refusing version port of an absent artifact kind. */
export class AbsentArtifactRootError extends Error {
  constructor(readonly kind: ArtifactKind) {
    super(`artifact kind '${kind}': its root is not in this project's registry, so it takes no part in file_version`);
    this.name = 'AbsentArtifactRootError';
  }
}

/** A `FileVersionService` stand-in whose every method throws {@link AbsentArtifactRootError}. */
export function absentKindVersions(kind: ArtifactKind): FileVersionService {
  return new Proxy({} as FileVersionService, {
    get(_target, prop) {
      // Not a thenable: an `await` on the port must not call into it.
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      return () => {
        throw new AbsentArtifactRootError(kind);
      };
    },
  });
}

/**
 * The record a facade keeps for its root: the user root's own `config.roots[]`
 * entry (extra properties included) when the root comes from the configuration,
 * otherwise the registry entry's four fields.
 */
function rootRecordOf(root: RegistryRoot, userRoots: readonly Root[]): FacadeRoot {
  if (kindDeclaration(root.kind).source === 'config') {
    const userRoot = userRoots.find((r) => r.id === root.id);
    if (userRoot) return userRoot;
  }
  // A code-source root: no `kind` in the record — the registry's kind sits
  // beside it (`RootRuntime.kind`), outside the user-root kinds of `config.roots[]`.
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
