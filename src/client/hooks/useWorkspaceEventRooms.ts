import { useEffect } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { WsEvent } from '../../shared/types.js';
import { createInvalidationBatcher } from '../lib/wsBatcher.js';
import { GIT_STATUS_CHANGED_KEYS } from '../lib/git-ws.js';
import { shadowDiffInvalidationFor } from '../lib/release-diff-invalidation.js';
import { REMOTE_RUNS_QUERY_KEY } from '../components/workspace-runs/remote-runs-shared.js';
import { notifyThreadAttention } from '../lib/thread-notifications.js';
import { useWorkspace } from './useWorkspace.js';

/**
 * 2.1.121 (M50 `1bd92aq2`, M56 mom65nly „Stan”) — the map „event → key” of the
 * WORKSPACE route, declared by the modules that bring its content: M56's
 * `git:status-changed` → `['shadow-diff']`, and the shadow list
 * `['git-shadows']` of the „Shadows (N)” entry and the picker (M28's map for
 * that key). 2.1.158 (M55 L5 `odxso9ah` „Stan”): `git:status-changed` →
 * `['remote-runs']`, the prefix of the list windows and of the page of one
 * Remote Run, because accepting, rejecting and fetching refs change a row's
 * shadow status. 2.1.158 (M28 8i5qf0xx „Stan”, ui-view `workspace-git`): M28's
 * whole map — `['git-status']`, `['git-log']`, `['git-shadows']` and (2.2.40)
 * `['git-changes']` — so the GIT page refreshes after a Fetch, Sync or Push of
 * any client. 2.1.161 (M50
 * `1bd92aq2`): the general rule — a workspace route whose module declares no
 * map is not invalidated by events (e.g. `/welcome`, `/workspace/settings`,
 * `/workspace/hosts`); nothing beyond the declared maps is invalidated, and
 * the frame never reloads after `headChanged` — the HEAD reload (M31 `ic35jwy6`) is a
 * project route's.
 */
export function workspaceRouteInvalidationsFor(kind: WsEvent['kind']): QueryKey[] {
  const keys: QueryKey[] = [];
  const shadowDiff = shadowDiffInvalidationFor(kind);
  if (shadowDiff) keys.push([...shadowDiff]);
  if (kind === 'git:status-changed') {
    for (const key of GIT_STATUS_CHANGED_KEYS) keys.push([...key]);
    keys.push([...REMOTE_RUNS_QUERY_KEY]);
  }
  return keys;
}

/**
 * 2.1.121 (M50 `1bd92aq2`) — the workspace route frame joins the event channel:
 * one socket per project of the workspace with a ready context (the registry's
 * listing, `live`), each in that project's room — there is no room of the
 * workspace level. Events go through the same batched invalidation as on a
 * project route (`createInvalidationBatcher`, one batcher for all the rooms).
 * A dropped socket reconnects after a second.
 */
export function useWorkspaceEventRooms(): void {
  const qc = useQueryClient();
  const { data: workspace } = useWorkspace();
  const live = (workspace?.projects ?? []).filter((p) => p.live).map((p) => p.id);
  const roomsKey = live.join('\u0000');

  useEffect(() => {
    if (roomsKey === '') return;
    const ids = roomsKey.split('\u0000');
    const batcher = createInvalidationBatcher(qc, 500);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let closed = false;
    const sockets = new Map<string, WebSocket>();
    const timers = new Set<number>();

    const connect = (projectId: string) => {
      const ws = new WebSocket(`${proto}//${location.host}/ws?project=${encodeURIComponent(projectId)}`);
      sockets.set(projectId, ws);
      ws.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data as string) as WsEvent;
          // M50 (`n06k1lnp`, `1bd92aq2`): the workspace frame handles
          // `thread:attention` like the project route — no cache invalidation,
          // so it skips the batcher and becomes a system notification at once.
          if (data.kind === 'thread:attention') {
            notifyThreadAttention(data);
            return;
          }
          for (const key of workspaceRouteInvalidationsFor(data.kind)) batcher.queue(key);
        } catch {
          /* ignore */
        }
      };
      ws.onclose = () => {
        if (closed) return;
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          if (!closed) connect(projectId);
        }, 1000);
        timers.add(timer);
      };
    };

    for (const id of ids) connect(id);
    return () => {
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      for (const ws of sockets.values()) ws.close();
      batcher.dispose();
    };
  }, [qc, roomsKey]);
}
