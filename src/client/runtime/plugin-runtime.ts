/**
 * `@c4s/plugin-runtime` — frontend half.
 *
 * The single, versioned surface a runtime plugin's frontend code compiles
 * against. It re-exports the host's live singletons; at runtime a plugin's
 * `import "@c4s/plugin-runtime"` resolves (via the import map) to a server-served
 * shim that reads these off `window.__c4s_shared` — so the plugin and host share
 * one plugin registry, one QueryClient, one EditorBridge, and one
 * extension-reference registry.
 *
 * `shared-runtime.ts` publishes this module's namespace onto the global; the
 * import-map shim re-exports it. The peers (react / react-dom / @tiptap/core /
 * @tanstack/react-query) are published the same way from `shared-runtime.ts`.
 */

import {
  confirmDestructive as hostConfirmDestructive,
  openModal as hostOpenModal,
  openPopover as hostOpenPopover,
  toast as hostToast,
  type ConfirmInput,
  type ToastArg,
} from '../ui/events.js';

/** `openPopover` as a plugin sees it: any `kind`, position plus the window's props. */
export type PluginOpenPopover = <R = unknown>(
  kind: string,
  input: { x: number; y: number; [prop: string]: unknown },
) => Promise<R | null>;
/** `openModal` as a plugin sees it: any `kind`, the window's props. */
export type PluginOpenModal = <R = unknown>(
  kind: string,
  props: Record<string, unknown>,
  options?: { dismissible?: boolean },
) => Promise<R | null>;
/** `toast` as a plugin sees it — three variants; a toast has no `kind`. */
export interface PluginToast {
  success(message: string, action?: ToastArg): void;
  error(message: string, action?: ToastArg): void;
  warning(message: string, action?: ToastArg): void;
}

export { clientPluginHost, registerFrontendModule } from '../core/plugin-host/host.js';
export { queryClient } from './query-client.js';
export { editorBridge } from './editor-bridge.js';
/**
 * 0.2.2 — a plugin that owns page ROUTES needs this, not just the singleton.
 *
 * `editorBridge` (above) is the read side every chip calls; `EditorBridgeProvider`
 * is the write side. 2.1.28 (M20 m20l11sc): the singleton delegates to the
 * NEAREST provider around the calling chip, so a plugin route that renders a
 * `DocEditor` for its entity's description wraps it in its own provider — with
 * none, `DocEditor` falls back to a no-op and chip clicks inside it do nothing.
 */
export { EditorBridgeProvider } from '../tiptap/EditorContext.js';

// M34/L11: frontend data-service singletons, each a mirror of the matching
// backend service already carried in MountContext. All bind to the shared
// `queryClient` above via their hooks — no second QueryClient. Additive to
// the current HOST_API_VERSION baseline (no version bump).
export { versionService } from './version-service.js';
export { tagsService } from './tags-service.js';
export { referencesService } from './references-service.js';
export { releasesService } from './releases-service.js';
export { useVersions, useVersionDetail, useRestoreVersion, useVersionDiff } from '../hooks/useVersions.js';
export { useTags, useEntityTags, useAssignTags, useRemoveEntityTag, useCreateTag } from '../hooks/useTags.js';
export { useReferences } from '../hooks/useReferences.js';
export { useReleases } from '../hooks/useReleases.js';
// 2.1.41 (M13, experimental) — the `refLookup` a slot gets from the host, built
// for entities handed in directly. `RefLookupEntry` is declared once, beside
// `EntityRefValue` in `/ui`; re-exported here because the hook returns it.
export { useRefLookup } from '../entities/useRefLookup.js';
export type { RefLookupEntry } from '../host-ui-kit/actions/EntityRefValue.js';

/**
 * 0.2.79 — the published equivalent of a host-only facade.
 *
 * `startSeededThread` opens the chat overlay on a fresh thread and seeds it. It
 * lives over the M53 chat store, which is a Zustand singleton rather than a
 * window event — so unlike `toast`, an envelope cannot re-create it by
 * dispatching. It was published for `c4s-plugin-ac`'s list screen; since
 * 2.1.119 that list mounts no action bar and seeds no thread, so no shipped
 * plugin consumes it — it stays part of the published surface (M05 `m05l11sc`).
 *
 * Published the same way `openPopover` / `toast.*` became `Popover` / `useToast`
 * when the host-only versions turned out to be things plugins legitimately
 * needed. Additive within the `2.0.0` baseline.
 */
export { startSeededThread } from '../chat/startSeededThread.js';
export type { StartSeededThreadOptions } from '../chat/startSeededThread.js';

// M13/L11: a PURE FUNCTION, not a singleton — no single-instance requirement.
export { lineDiffHunks } from './line-diff.js';

/**
 * 2.1.20 (M50 `tbeatf5z`) — the shell's four window facades, exposed to plugins
 * as browser values: the very functions the host's own modules open windows
 * with (`ui/events.ts`), not a copy. A plugin operates a `kind`, never a host
 * event — the `c4s:*` events and their payloads are not plugin surface.
 *
 * Only the TYPE differs from the host's helpers: the host types `kind` against
 * its own maps (`PopoverMap` / `ModalMap` / `ConfirmKind`), while a plugin's
 * kinds enter dynamically, so here `kind` is an open string with no check
 * against those maps (M50 `l5pextnd`). The runtime value is the same function.
 * Additive within the current baseline (M33 `m33load01`), no version bump.
 */
export const openPopover = hostOpenPopover as unknown as PluginOpenPopover;
export const openModal = hostOpenModal as unknown as PluginOpenModal;
export const confirmDestructive = hostConfirmDestructive as (
  kind: string,
  options: ConfirmInput,
) => Promise<boolean>;
export const toast: PluginToast = hostToast;

export { HOST_API_VERSION } from '../../shared/plugin-host/manifest.js';
export type { FrontendModule } from '../core/plugin-host/types.js';
export type { EditorBridge } from '../tiptap/EditorContext.js';
export type { VersionServiceSingleton } from './version-service.js';
export type { TagsServiceSingleton } from './tags-service.js';
export type { ReferencesServiceSingleton } from './references-service.js';
export type { ReleasesServiceSingleton } from './releases-service.js';
