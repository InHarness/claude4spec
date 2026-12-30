import { kindHasFacade } from '../../shared/root-kinds.js';
import { systemRootKindOfProject } from '../lib/root-kind.js';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { WsEvent } from '../../shared/types.js';
import { createInvalidationBatcher } from '../lib/wsBatcher.js';
import { handleGitStatusChanged, handleLiveUpdateReconnected } from '../lib/git-ws.js';
import { handleProjectDisposed } from '../lib/project-disposed.js';
import { PROJECT_ID } from '../lib/api-core.js';
import { useFileEventsStore } from '../state/fileEvents.js';
import { isHtmlPreviewPath, previewFileTypeOf, useHtmlViewerStore } from '../state/htmlViewer.js';
import { artifactVersionsKey } from './useArtifactVersions.js';
import { refreshProjectPluginCommands, reloadFrontendPlugins } from '../runtime/boot-plugins.js';
import { entityChangeKeys, tagChangeKeys } from '../lib/entity-invalidation.js';
import { releaseDiffInvalidationFor, shadowDiffInvalidationFor } from '../lib/release-diff-invalidation.js';
import { absorbOwnEcho, absorbOwnReleaseEcho, resetOwnWrites } from '../lib/own-writes.js';
import { workflowRunInvalidationFor } from '../lib/workflow-runs-api.js';
import { workflowDescriptionInvalidationFor } from '../lib/workflow-description-api.js';
import { announceThreadChanged, threadListInvalidationFor } from '../chat/useThreadList.js';
import { notifyThreadAttention } from '../lib/thread-notifications.js';

/**
 * M33 phase 3: window event dispatched once a plugin reload has re-pinned the
 * registry. Editors do NOT listen for it — they follow the registry's schema
 * version directly (`tiptap/useEditorSchema.ts`), which also covers the initial
 * non-blocking boot. Kept for any non-editor consumer.
 */
export const PLUGINS_RELOADED_EVENT = 'c4s:plugins-reloaded';

export function useFileWatcher() {
  const qc = useQueryClient();

  useEffect(() => {
    const batcher = createInvalidationBatcher(qc, 500);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    // M31: WS rooms are per-project — the server refuses a missing ?project.
    const url = `${proto}//${location.host}/ws?project=${encodeURIComponent(PROJECT_ID)}`;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;

    let opened = false;

    const connect = () => {
      ws = new WebSocket(url);
      ws.onopen = () => {
        // 2.1.47: frames broadcast while the socket was down are gone.
        if (opened) {
          handleLiveUpdateReconnected();
          // 2.1.48: an own save's echo may have been among the lost frames.
          resetOwnWrites();
        }
        opened = true;
      };
      ws.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data) as WsEvent;
          // M50 (`n06k1lnp`): `thread:attention` is no cache invalidation — it
          // skips the batcher and becomes a system notification at once.
          if (data.kind === 'thread:attention') {
            notifyThreadAttention(data);
            return;
          }
          // 2.1.9: a system root WITH A FACADE (`skills`, M52) is a page tree like
          // any user root — it takes the page branch below, keyed by its rootId.
          const systemRootKind = data.kind === 'file:changed' ? systemRootKindOfProject(data.rootId) : undefined;
          const systemKind = systemRootKind && !kindHasFacade(systemRootKind) ? systemRootKind : undefined;
          // 2.1.45 (M17 m17ui001): the release diff — Compare tab and the
          // unreleased counter — refreshes on its own event list, before the
          // per-kind branches below (some of its events have no branch there).
          // Content events reach only the diffs against `current`; a file of a
          // system root without a facade is not diff content (entities have
          // `entity:changed`, releases their lifecycle events).
          const releaseDiff = systemKind ? null : releaseDiffInvalidationFor(data.kind);
          if (releaseDiff) batcher.queueFilters(releaseDiff.id, releaseDiff.filters);
          // 2.1.46 (M17 m17ui001): the Shadows tab's delta moves with HEAD and the shadow refs.
          const shadowDiff = shadowDiffInvalidationFor(data.kind);
          if (shadowDiff) batcher.queue([...shadowDiff]);
          // 2.1.113 (M66 L5 `k4f5501k` „Stan”): a file of the workflow runs
          // root changed — the list and every open run detail refetch.
          for (const key of workflowRunInvalidationFor(data)) batcher.queue([...key]);
          // 2.1.129 (M70 L5 `o9r2mtj1` „Stan”): the description file changed —
          // outside C4S or by the agent's write — the graph view refetches.
          for (const key of workflowDescriptionInvalidationFor(data)) batcher.queue([...key]);
          // M53 (`2xghiewo` „Odświeżenie na żywo”), M49 (`7xmafzkd`): every
          // `thread:changed` re-reads the thread list, without a page reload.
          for (const key of threadListInvalidationFor(data)) batcher.queue([...key]);
          // M53 (`2xghiewo` „Przeczytanie”): the overlay marks the shown thread
          // read when its turn settles — it hears that through a window event.
          announceThreadChanged(data);
          if (data.kind === 'file:changed' && systemKind) {
            // 2.1.8: the base `file:changed` fires for EVERY registry root. A
            // system root is routed by its KIND (asked of the registry), never
            // by its id. Briefs keep their reload-or-confirm flow; plans and
            // patches refetch; entities and releases have their own projection
            // events (`entity:indexed`, release cache).
            if (systemKind === 'briefs') {
              batcher.queue(['briefs', 'list']);
              batcher.queue(artifactVersionsKey('brief', data.path));
              if (data.origin === 'external') useFileEventsStore.getState().notifyBriefExternalChange(data.path);
              else batcher.queue(['briefs', 'detail', data.path]);
            } else if (systemKind === 'plans') {
              batcher.queue(['plans']);
              batcher.queue(['plan', 'detail', data.path]);
              batcher.queue(artifactVersionsKey('plan', data.path));
            } else if (systemKind === 'patches') {
              // 2.1.48: never an own save's echo — the record store writes a
              // patch with `chain: false` under its suppress token, so this is
              // another writer (an agent's tool, a chain-running service) and
              // the open detail must refresh (see `lib/own-writes.ts`).
              batcher.queue(['patches', 'list']);
              batcher.queue(['patches', 'detail', data.path]);
              batcher.queue(artifactVersionsKey('patch', data.path));
            } else if (systemKind === 'releases') {
              // 2.1.49 (m17ui001): a release write of THIS tab in flight
              // refetches the list itself right after its answer — the echo
              // would download it twice (`lib/own-writes.ts`).
              if (!absorbOwnReleaseEcho()) batcher.queue(['releases']);
            }
          } else if (data.kind === 'file:changed') {
            // 0.1.96 multiroot: page trees + documents are keyed by rootId.
            batcher.queue(['pages', data.rootId]);
            if (previewFileTypeOf(data.rootId, data.path) === 'code') {
              // 2.1.89 (M62 `ppy5esvs` „Mapa zdarzeń”): a code file is a
              // read-only preview — no editor, no reload dialog. Every
              // `file:changed` of the root, the mass change of a branch switch
              // outside C4S included, invalidates `['code-file', rootId]`: the
              // open preview refetches the target branch's file, the tree
              // refetches above, and the page is never reloaded.
              batcher.queue(['code-file', data.rootId]);
            } else if (isHtmlPreviewPath(data.path, data.rootId)) {
              // M30: a raw entry is a read-only preview — no editor, no reload
              // dialog; the open iframe just reloads. 2.1.8: on the base
              // `file:changed` (M30 has no reaction of its own), narrowed to the
              // raw entries of the root kind's file map (2.1.23).
              useHtmlViewerStore.getState().notifyChanged(data.rootId, data.path);
            } else if (data.origin === 'external') {
              useFileEventsStore.getState().notifyExternalChange(data.rootId, data.path);
            } else {
              batcher.queue(['page', data.rootId, data.path]);
            }
          } else if (data.kind === 'sidebar:accordions-changed') {
            // 2.1.9 (M02): a root's accordion array changed (a reducer root
            // recomputed, or the context rebuilt) — one key, the whole array.
            batcher.queue(['sidebar-accordions']);
          } else if (data.kind === 'entity:changed') {
            // 2.1.19 (M13 m13ui000): the host's own list/detail map — see
            // `entity-invalidation.ts`. Version history is not on it.
            for (const key of entityChangeKeys(data.entityType, data.slug)) batcher.queue(key);
          } else if (data.kind === 'entity:indexed') {
            // M29: a file-watch reindex (external edit / git pull). Invalidate
            // the same React Query keys as a write-API change — idempotent.
            for (const key of entityChangeKeys(data.type, data.slug)) batcher.queue(key);
          } else if (data.kind === 'tag:changed') {
            // 0.2.11: every active type, not three hardcoded ones. A tag
            // change alters the tag chips on every entity list, but this
            // invalidated only endpoints/dtos/database-tables -- so ui-view,
            // ac, design-system, diagram and all plugin lists kept rendering
            // the old tags.
            for (const key of tagChangeKeys()) batcher.queue(key);
          } else if (data.kind === 'section:indexed') {
            batcher.queue(['sections']);
          } else if (data.kind === 'todos:changed') {
            batcher.queue(['todos']);
          } else if (data.kind === 'pageLinks:changed') {
            batcher.queue(['pageLinks']);
          } else if (data.kind === 'plan:updated') {
            /**
             * 0.2.15 — invalidation keys off `planPath` and ONLY off `planPath`.
             * `threadId` names the author of the write, not the owner of the
             * plan (a plan has no owning thread — several may attach), and it is
             * null for a write made outside any thread. The `by-thread` entry
             * below is a cache keyed by thread, so it is refreshed only when the
             * event actually names one.
             */
            /*
             * 2.1.48: the plan editor's own Save broadcasts this event with
             * `threadId: null`. Its mutation owns every key that save moves: it
             * wrote the whole-file detail cache and invalidates the versions,
             * the plans list and the by-thread cache itself — so the absorbed
             * echo queues nothing (`lib/own-writes.ts`). An event naming a
             * thread is an agent's write and is never offered to the ledger.
             */
            const ownEcho = data.threadId === null && absorbOwnEcho('plans', data.planPath);
            if (!ownEcho) {
              batcher.queue(['plan', 'detail', data.planPath]);
              batcher.queue(artifactVersionsKey('plan', data.planPath));
              batcher.queue(['plans']);
              batcher.queue(['threads']);
            }
            if (data.threadId) batcher.queue(['plan', 'by-thread', data.threadId]);
          } else if (data.kind === 'index:status-changed') {
            /**
             * 0.2.77 — a projection changed freshness, in either direction.
             * Invalidating the card's key is the whole client-side mechanism:
             * there is no polling loop, and none is wanted. The banner, the
             * sidebar indicator and the settings card all render off this one key.
             */
            batcher.queue(['index-status']);
          } else if (data.kind === 'git:status-changed') {
            // 2.1.10 (M28): the module's WS → query map — refetch the git
            // status; a HEAD change from another client reloads the route.
            handleGitStatusChanged(data, batcher);
          } else if (data.kind === 'plugin:reloaded') {
            // M33 (`m33l7pln` step 5): a plugin in the pool was installed/
            // removed/edited. Refetch this project's manifest, import newly
            // announced frontends, re-pin editor extensions + commands, then
            // invalidate the plugin-derived caches. A rebuilt frontend this tab
            // already imported is not re-imported: the document reloads once
            // no editor holds unsaved changes (2.1.22, `m33l5man`).
            void reloadFrontendPlugins({ name: data.name, tier: data.tier }).finally(() => {
              window.dispatchEvent(new CustomEvent(PLUGINS_RELOADED_EVENT, { detail: data }));
            });
            batcher.queue(['plugins-meta']);
            batcher.queue(['meta-entities']);
            batcher.queue(['config']);
            batcher.queue(['entities']);
          } else if (data.kind === 'briefs:changed') {
            batcher.queue(['briefs', 'list']);
            if (data.path) {
              batcher.queue(artifactVersionsKey('brief', data.path));
              if (data.origin === 'external') {
                // Agent / on-disk edit — route through externalChange so the open
                // BriefEditor can reload (clean) or confirm (dirty), like pages.
                useFileEventsStore.getState().notifyBriefExternalChange(data.path);
              } else if (!absorbOwnEcho('briefs', data.path)) {
                // Another non-external writer (another tab, a server write) —
                // silently reconcile. 2.1.48: the echo of THIS tab's save is
                // absorbed — its mutation already wrote the whole-file detail
                // cache, and a refetch would re-download it (`lib/own-writes.ts`).
                batcher.queue(['briefs', 'detail', data.path]);
              }
            }
          } else if (data.kind === 'patches:changed') {
            // 2.1.4: the patch thread's agent changes the patch state itself
            // (`mark_patch_applied` / `mark_patch_rejected`), and a user can
            // change it in the Settings popover. The frontmatter projection
            // broadcasts this on every real change, so an open `/patches/:path`
            // refreshes instead of showing the old state until something else
            // refetches.
            // 2.1.48: except the echo of THIS tab's own state change — its
            // mutation already refetches the detail (`lib/own-writes.ts`). A
            // content save broadcasts nothing, so it has no echo here.
            batcher.queue(['patches', 'list']);
            if (data.path && !absorbOwnEcho('patches', data.path)) {
              batcher.queue(['patches', 'detail', data.path]);
              // 2.1.102: the History tab (FileVersionHistory) reads this key; a
              // body change by another writer must refresh it, like plans.
              batcher.queue(artifactVersionsKey('patch', data.path));
            }
          } else if (data.kind === 'plans:changed') {
            // v0.1.129 fix: previously unhandled — parsed then silently
            // dropped, so a plan title/frontmatter change or an external edit
            // (via project-context.ts's watcher fan-out) never invalidated
            // the plans list or that plan's detail/versions queries in any
            // OTHER open tab. Mirrors `briefs:changed`, minus the
            // reload-or-confirm dialog flow (plans don't have one).
            batcher.queue(['plans']);
            if (data.path) {
              batcher.queue(['plan', 'detail', data.path]);
              batcher.queue(artifactVersionsKey('plan', data.path));
            }
          } else if (data.kind === 'project:disposed') {
            // M31: this project's ProjectContext was invalidated (config
            // change, workspace detach, or 0.1.123 a branch checkout in
            // ANOTHER tab) and the room is about to close. Every cached query
            // now points at a stale/about-to-be-torn-down context — reload
            // rather than let this tab keep reading/writing stale state.
            // 2.1.16: except an activation change (`reason`) — see
            // `handleProjectDisposed`.
            handleProjectDisposed(data, {
              reload: () => window.location.reload(),
              invalidateAll: () => void qc.invalidateQueries(),
              refreshPluginCommands: () => void refreshProjectPluginCommands(),
            });
          }
        } catch {
          /* ignore */
        }
      };
      ws.onclose = () => {
        if (closed) return;
        reconnectTimer = window.setTimeout(connect, 1000);
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
      batcher.dispose();
    };
  }, [qc]);
}
