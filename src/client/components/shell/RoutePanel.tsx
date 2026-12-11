import type { ComponentType } from 'react';
import { WorkflowGraphRoutePanel } from '../workflow/WorkflowGraphRoutePanel.js';

/**
 * 2.1.149 (M50 `8h2a734u`, L5 `tehej2wz`) — the sidebar's `Panel trasy` slot.
 *
 * A slot entry names the ui-view of its module that it belongs to — by the
 * view's `url` (without the project prefix) — and the content it brings. The
 * shell renders the entry whose `url` equals the current route path (without
 * the project prefix) exactly — not a prefix match like the active sidebar
 * entry; with no matching entry the region does not exist. The shell keeps neither the panel's data
 * nor the state of its content: both belong to the module that occupies the
 * slot. At most one entry per route.
 */
export interface RoutePanelEntry {
  /** `url` of the ui-view named in the entry's visibility condition. */
  url: string;
  /** The content the owning module brings. */
  component: ComponentType;
}

/**
 * The closed list of `Panel trasy` entries. M70 (`m70-requires-m50`): the
 * workflow description graph (ui-view `workflow-graph`, `/workflow`).
 */
export const ROUTE_PANEL_ENTRIES: readonly RoutePanelEntry[] = [
  { url: '/workflow', component: WorkflowGraphRoutePanel },
];

/** The entry whose ui-view `url` equals the route path, or none. */
export function routePanelEntryFor(
  pathname: string,
  entries: readonly RoutePanelEntry[] = ROUTE_PANEL_ENTRIES,
): RoutePanelEntry | null {
  return entries.find((entry) => entry.url === pathname) ?? null;
}

/**
 * The region: it takes the column height left between the regions above it
 * and the OTHERS link and scrolls by itself. The page tree above it is capped
 * at half the column, and the region keeps a minimum height, so it never
 * collapses to zero. No matching entry → no region.
 */
export function RoutePanel({ pathname }: { pathname: string }) {
  const entry = routePanelEntryFor(pathname);
  if (!entry) return null;
  const Content = entry.component;
  return (
    <div
      className="flex-1 min-h-[8rem] overflow-auto nice-scroll"
      data-route-panel=""
      style={{ borderTop: '1px solid var(--c-hair)' }}
    >
      <Content />
    </div>
  );
}
