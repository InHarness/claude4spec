import { useEffect } from 'react';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { Settings as SettingsIcon } from 'lucide-react';
import { WorkspaceHeaderEntry } from '../workspace/WorkspaceHeaderEntry.js';
import { WorkspaceShadowsEntry } from '../shadows/WorkspaceShadowsEntry.js';
import { RemoteRunsEntry } from '../workspace-runs/RemoteRunsEntry.js';
import { useWorkspaceEventRooms } from '../../hooks/useWorkspaceEventRooms.js';
import { TypeRail } from '../workspace/TypeRail.js';

/**
 * M50 `1bd92aq2` — the frame of the WORKSPACE routes (a route declares its kind
 * through `staticData.routeKind`, L5 `tehej2wz`). A workspace route has no
 * project, so the frame renders none of what assumes one: no project sidebar,
 * no chat overlay, no chat handle, no staleness bar. 2.1.121: the frame joins
 * the event channel — the rooms of every project of the workspace with a ready
 * context (`useWorkspaceEventRooms`), through the same batched invalidation
 * as a project route, with the map the route's modules declare; it never
 * reloads after `headChanged`. One bar above the outlet: the `Nagłówek` slot
 * entries of the workspace route (2.1.158: no application branding — it stands
 * on the rail), whose content their module declares (M31; 2.1.121: M56's
 * „Shadows (N)”; 2.1.124: M55's „Remote runs”). One frame serves
 * every workspace route. The bar's other shell element is the gear to the
 * workspace settings page (`/workspace/settings`, M26 `m26route`) — the way the
 * project route's gear leads to `/settings`. 2.1.150: the rail (M50 `8h2a734u`)
 * assumes no project, so it stays: at the window's left edge, before the bar
 * and the outlet, with `Home` highlighted — 2.1.158: unless an entry of the
 * rail footer (`Stopka szyny`) claims the route, e.g. the GIT button on
 * `/workspace/git`.
 */
export function WorkspaceFrame() {
  useWorkspaceEventRooms();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // The theme needs nothing here: the document's inline theme script ran before
  // mount, and the OS-scheme subscription lives at `themeStore` module scope.
  useEffect(() => {
    document.title = 'claude4spec';
  }, []);

  return (
    <div
      className="h-full w-full flex"
      style={{ background: 'var(--c-bg)', color: 'var(--c-ink)' }}
      data-testid="workspace-frame"
    >
      <TypeRail route="workspace" path={pathname} />
      <div className="flex-1 min-w-0 h-full flex flex-col" data-testid="workspace-frame-main">
      <header
        className="shrink-0 flex items-center gap-2 px-3.5 py-2"
        style={{ background: 'var(--c-panel)', borderBottom: '1px solid var(--c-hair)' }}
        data-testid="workspace-frame-bar"
      >
        <WorkspaceHeaderEntry />
        <WorkspaceShadowsEntry />
        <RemoteRunsEntry />
        <Link
          to="/workspace/settings"
          className="shrink-0 rounded p-1"
          style={{ color: 'var(--c-muted)' }}
          title="Workspace settings"
          aria-label="Open workspace settings"
        >
          <SettingsIcon size={13} />
        </Link>
      </header>
      <div className="flex-1 min-h-0 w-full flex">
        <Outlet />
      </div>
      </div>
    </div>
  );
}
