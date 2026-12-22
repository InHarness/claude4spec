/**
 * Client-side plugin manifest. Extends the shared EntityModuleManifest with
 * frontend-only slots (React components, sidebar tab, routes, editor
 * extensions).
 *
 * 2.1.20 — a plugin's frontend enters the client registry ONLY through its own
 * `registerFrontendModule(module)` call (registration mounts nothing); the host
 * mounts every active module afterwards, in the `mountFrontend` step. The plugin
 * state slice (`stateSlice`) and `sidebarTab.emptyState` are gone from the
 * contract.
 *
 * Required slots (M13 `z7l89jhf`): `renderChip`, `renderCard`, `useGetBySlug`
 * and `listByTags` — a module missing any of them is rejected at registration
 * (`slot-rules.ts`). Everything else is optional but bound by three consistency
 * rules: `routes` and `detailPanel` both or neither; a hidden type (neither)
 * declares `renderOverlay`; a type with a detail route does not.
 */

import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { AnyRoute } from '@tanstack/react-router';
import type {
  EntityModuleManifest,
  PluginPartition,
} from '../../../shared/plugin-host/types.js';
import type {
  EntityChipProps,
  EntityCardProps,
  EntityRowProps,
  EntityOverlayProps,
  EntityDetailProps,
} from '../../entities/registry.js';
import type { EditorExtensionRegistration } from '../../tiptap/registry.js';

export interface SidebarTabSlot {
  /** M33/0.1.121: `lucide-react` is a declared, externalized peer — the icon
   * resolves to it directly, not to a copy bundled inside the plugin. */
  icon: LucideIcon;
  label: string;
  /**
   * The DEFAULT order of the ELEMENTS entries (2.1.50, M13 `e8xcx6g7`): it holds
   * when the project has no `elementsMenu`, and for the visible types the layout
   * does not place, which stand after its entries.
   */
  order: number;
  // 2.1.20 — `emptyState` removed: the sidebar reads only `icon`, `label` and
  // `order`, and a type's list page carries its own empty text.
}

/**
 * Re-exported here so plugins can satisfy the slot shape without depending on
 * the legacy entity registry directly.
 */
export type { EntityChipProps, EntityCardProps, EntityRowProps, EntityOverlayProps, EntityDetailProps };

/**
 * L? (M33 phase 3) — a plugin's page-routing contribution. A FACTORY, not a
 * static route array: a plugin can't reference the host's `rootRoute` at
 * authoring time, but `createRoute` needs `getParentRoute: () => rootRoute`. The
 * host calls it once during `mountFrontend`, passing its live `rootRoute`, and
 * mounts the returned routes into its single TanStack Router (see
 * `rebuildRouteTree` in `client/router.tsx`). Routes are deduped by `path`
 * against the host's base routes (first wins).
 */
export type RouteTreeFragment = (ctx: { rootRoute: AnyRoute }) => AnyRoute[];

export interface FrontendModule extends EntityModuleManifest {
  /** L8 — chip rendered inline by InlineMentionView etc. */
  renderChip: ComponentType<EntityChipProps<unknown>>;

  /** L8 — full card rendered by SingleElementView. */
  renderCard: ComponentType<EntityCardProps<unknown>>;

  /**
   * L8 — list row rendered by ElementListView / TaggedListView.
   *
   * OPTIONAL. Without it the type is not rendered by `<element_list/>` or
   * `<tagged_list/>` — unsupported BY CONTRACT rather than by accident: the
   * list views say so inline instead of rendering an empty slot. It stays
   * reachable through its chip and its card.
   */
  renderRow?: ComponentType<EntityRowProps<unknown>>;

  /**
   * L5 — entity detail panel DECLARATION, which the host never renders: the
   * type's detail page is rendered by the component of its `routes` fragment.
   *
   * OPTIONAL, and bound to {@link routes}: a type declares BOTH or NEITHER.
   * Neither = a hidden entity. `EntityDetailProps` is a contract only for a
   * type that declares this slot at all.
   *
   * 2.1.16 — the host checks only the slot's SHAPE and never renders it: the
   * detail route is mounted by `routes`, and that route hands the four
   * `EntityDetailProps` fields to the plugin's own panel. The host calls none of
   * the callbacks.
   */
  detailPanel?: ComponentType<EntityDetailProps>;

  /**
   * Content of the host's `<type>-expand` window, opened by a click on a HIDDEN
   * entity's chip or card (2.1.20: the host opens the window through the shell's
   * `openModal`; the chip opens nothing itself).
   *
   * 0.2.16 — required exactly when the type is hidden (no `routes`, no
   * `detailPanel`), and forbidden otherwise: a type WITH a detail route sends
   * its clicks to `editorBridge.openEntity`, and an overlay slot beside that route
   * would be a second, contradictory answer to "where does a click go".
   *
   * The overlay is the entity's own — the host owns the click mechanism
   * (`openEntityHandler` → `openModal('<type>-expand')` → `ModalHost`), the
   * entity owns what appears.
   * That split is the same one `renderChip` already lives under: a slot stays
   * declarative, the host-resolver keeps the wiring.
   */
  renderOverlay?: ComponentType<EntityOverlayProps>;

  /**
   * REQUIRED — TanStack Query hook resolving an entity by slug. Called by the
   * host-resolver (chip, card, reference lists, the release-diff entity card),
   * never by a render slot.
   */
  useGetBySlug: (
    slug: string | null
  ) => { data: unknown | null | undefined; isLoading: boolean };

  /**
   * REQUIRED — async list of entity slugs of this type filtered by tags. Used by
   * TaggedListView / TaggedListMixedView NodeViews to avoid per-type API switches.
   */
  listByTags: (args: { tags: string[]; filter: 'and' | 'or' }) => Promise<Array<{ slug: string }>>;

  /** L5 — sidebar tab descriptor. Optional (some plugins omit a tab). */
  sidebarTab?: SidebarTabSlot;

  /**
   * L8 — editor extensions (custom NodeViews, slash commands `/<type>`, mention
   * sources) the host pins onto its single Tiptap instance via `mountFrontend`.
   * Optional; built-in modules register theirs directly, runtime plugins ship
   * them here.
   */
  editorExtensions?: EditorExtensionRegistration[];

  /**
   * Phase 3 — page routes this module owns, as a factory bound to the host's
   * `rootRoute`. The host mounts them into its single TanStack Router.
   *
   * OPTIONAL, and bound to {@link detailPanel}: a type declares BOTH or NEITHER
   * (0.2.16). A detail panel with no route to render it on, or a route with no
   * panel to put on it, is a manifest the host refuses — not because the halves
   * are technically inseparable, but because either half alone is a promise the
   * other one has to keep.
   */
  routes?: RouteTreeFragment;
}

export interface ClientPluginHost {
  registerFrontendModule(module: FrontendModule): void;
  /** Apply the project's partition — usually fed from GET /api/_meta/entities; reads `types.active`. */
  applyActivation(state: PluginPartition | null): void;
  listAvailable(): FrontendModule[];
  listEntities(): FrontendModule[];
  getEntity(type: string): FrontendModule | null;
  getAvailable(type: string): FrontendModule | null;
  isActive(type: string): boolean;
  /**
   * 0.2.80 — subscribe to registry CHANGES. Returns an unsubscribe.
   *
   * Plugin frontends are imported non-blocking, after first paint, so anything
   * that reads the registry during render can read it BEFORE the type it is
   * looking for arrives. For a route that is merely late; for a chip it is
   * wrong and permanent, because a ProseMirror NodeView renders once and has no
   * reason of its own to run again — the reader is left with "unknown type" on
   * a type that registered a moment later.
   *
   * This is what lets those readers re-render instead of guessing at a delay.
   */
  onRegistryChanged(listener: () => void): () => void;

  /**
   * A monotonic counter of those changes, bumped by the host itself.
   *
   * The pair exists so a `useSyncExternalStore` snapshot can be read at any
   * moment, including BEFORE anything subscribed — see the note on the
   * implementation.
   */
  registryVersion(): number;
}
