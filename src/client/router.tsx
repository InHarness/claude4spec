import { useEffect, useMemo, useState } from 'react';
import {
  createRouter,
  createRootRouteWithContext,
  createRoute,
  useLocation,
  useParams,
  useSearch,
  useNavigate,
  useRouter,
  Navigate,
  useRouterState,
  type AnyRoute,
} from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { RootLayout } from './App.js';
import { EditorToolbar } from './components/EditorToolbar.js';
import { HomeRedirect } from './components/HomeRedirect.js';
import { Editor } from './components/Editor.js';
import { PageVersionHistory } from './components/PageVersionHistory.js';
import { HtmlViewer } from './components/HtmlViewer.js';
import { CodeViewer } from './components/CodeViewer.js';
import { hasSourcesSubject } from './lib/capabilities.js';
import { previewFileTypeOf } from './state/htmlViewer.js';
import { TagsList } from './components/TagsList.js';
import { TodosList } from './components/TodosList.js';
import { PageLinksList } from './components/PageLinksList.js';
import { PlanPage } from './components/PlanPage.js';
import { RELEASES_TABS, ReleasesPage } from './components/ReleasesPage.js';
import { WorkspaceShadowsPage } from './components/shadows/WorkspaceShadowsPage.js';
import { WorkspaceGitPage } from './components/git/WorkspaceGitPage.js';
import { WorkspaceHostsPage } from './components/runner-hosts/WorkspaceHostsPage.js';
import { WorkspaceRunsPage } from './components/workspace-runs/WorkspaceRunsPage.js';
import { WorkspaceRunPage } from './components/workspace-runs/WorkspaceRunPage.js';
import { WORKSPACE_RUNS_SHOW } from './lib/workspace-shadows.js';
import { PlansListPage } from './components/PlansListPage.js';
import { ReleaseDetail } from './components/ReleaseDetail.js';
import { BriefsList } from './components/BriefsList.js';
import { BriefDetail } from './components/BriefDetail.js';
import { WorkflowRunsList } from './components/workflow-runs/WorkflowRunsList.js';
import { WorkflowRunPage } from './components/workflow-runs/WorkflowRunPage.js';
import { WorkflowGraphView } from './components/workflow/WorkflowGraphView.js';
import { WorkflowTemplatePicker } from './components/workflow/WorkflowTemplatePicker.js';
import { PatchDetail } from './components/PatchDetail.js';
import { OnboardingPage } from './components/onboarding/OnboardingPage.js';
import { needsOnboarding } from './components/onboarding/onboardingFlow.js';
import { WelcomePage } from './components/onboarding/WelcomePage.js';
import { CreateProjectPage } from './components/CreateProjectPage.js';
import { SettingsPage } from './components/settings/SettingsPage.js';
import { WorkspaceSettingsPage } from './components/settings/WorkspaceSettingsPage.js';
import { useBaseRootId, useConfig, useHasBriefs, useHasPages, useHasPlans, useHasWorkflow, useRoots } from './hooks/useConfig.js';
import { EditorBridgeProvider } from './tiptap/EditorContext.js';
import { usePageViewStore } from './state/pageView.js';
import { usePersistLastPageOnOpen } from './hooks/useLastPage.js';
import { usePages } from './hooks/usePages.js';
import { isMarkdownPath, resolveDirectoryDefault } from '../shared/page-files.js';
import type { EntityType } from '../shared/entities.js';
import { clientPluginHost } from './core/plugin-host/host.js';
import { PROJECT_ID } from './lib/api-core.js';
import type { ConfigResponse } from './lib/api.js';
import { frontendPluginsBooted, pluginBootPending } from './runtime/boot-plugins.js';
import { LoadingState } from './host-ui-kit/actions/LoadingState.js';
import { useRenamedRoot } from './state/rootRenames.js';

/**
 * Resolve a TanStack Router navigate target for an entity type/slug pair via
 * the plugin host's `pathPrefix` slot. Avoids hardcoded type → URL switches
 * across the router.
 */
type NavigateFn = ReturnType<typeof useNavigate>;

// M33 phase 3: exported so a de-hardcoded entity route fragment (e.g. the
// transitional `database-table/routes.tsx`) reuses the SAME host navigation
// helpers instead of duplicating the type→URL resolution.
// 0.2.90: resolved through `getEntity` only — a type deactivated in this project
// has no mounted route to navigate to, and `getEntity` is the single point of
// truth for deactivation on every consumer.
export function navigateToEntity(navigate: NavigateFn, type: EntityType, slug: string): void {
  const mod = clientPluginHost.getEntity(type);
  if (!mod) return;
  navigate({ to: `${mod.pathPrefix}/$slug`, params: { slug } } as never);
}

function navigateToEntityList(navigate: NavigateFn, type: EntityType): void {
  const mod = clientPluginHost.getEntity(type);
  if (!mod) return;
  navigate({ to: mod.pathPrefix } as never);
}

export function navigateToSection(
  navigate: NavigateFn,
  pagePath: string,
  anchor: string,
  rootId: string,
): void {
  navigate({
    to: '/space/$rootId/$',
    params: { rootId, _splat: pagePath },
    hash: `anchor-${anchor}`,
  } as never);
}

export interface RouterContext {
  queryClient: QueryClient;
}

// 2.1.46 (ui-view `releases-list` → params): `/releases?tab=list|compare`.
// `tab` says which tab a visit lands on. An invalid value is ignored, not an
// error. Clicks on the tabs stay screen state (`ReleasesPage`). 2.1.121: no
// Shadows tab and no `ref` — shadows live on `/workspace/shadows`.
const releasesSearch = z.object({
  tab: z.enum(RELEASES_TABS).optional().catch(undefined),
});

// 2.1.121 (ui-view `workspace-shadows` → params): `/workspace/shadows?ref=<shadow id>&repoRoot=<abs>`.
// `ref` presets the picker (percent-encoded by the router — the id may contain
// `/`); `repoRoot` names the repository, absent = the workspace's repository.
// 2.1.139: `scope` narrows the review — `project:<projectId>` or `outside`;
// absent = All. Picking a filter entry replaces the history entry.
const workspaceShadowsSearch = z.object({
  ref: z.string().min(1).optional().catch(undefined),
  repoRoot: z.string().min(1).optional().catch(undefined),
  scope: z.string().min(1).optional().catch(undefined),
});

// 2.1.127 (ui-view `workspace-runs` → params): `/workspace/runs?show=active|finished`.
// `show` presets the list filter; absent or invalid = All. No `runId` — one
// Remote Run has its own page, `/workspace/runs/$runId`.
const workspaceRunsSearch = z.object({
  show: z.enum(WORKSPACE_RUNS_SHOW).optional().catch(undefined),
});

/**
 * M33 phase 3: the single host root route. Exported so a `RouteTreeFragment`
 * factory can attach its routes via `createRoute({ getParentRoute: () => rootRoute })`.
 */
export const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HomeRedirect,
});

// 0.1.96 multiroot: the shared page route is keyed by `(rootId, splat path)`.
const spaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/space/$rootId/$',
  component: PageRoute,
});

// 0.1.96 multiroot: legacy `/pages/$` deep-links redirect to the built-in root.
const legacyPageRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/pages/$',
  component: LegacyPageRedirect,
});

// M33 phase 3: the 3 `/database-tables` routes are no longer hardcoded here.
// They are contributed as a `RouteTreeFragment` by the `database-table`
// FrontendModule shipped in the preinstalled `c4s-plugin-simple-database-tables`
// plugin (the in-host built-in module was removed in brief 0-1-82-to-0-1-83), and
// mounted by `mountFrontend` once the plugin's frontend bundle loads.

// 0.2.16: the `/ui-views`, `/design-systems` and `/acs` routes are no longer
// hardcoded here either. Each type contributes its own `RouteTreeFragment` from
// `entities/<type>/routes.tsx`, wired onto its `FrontendModule.routes` slot —
// which the plugin contract now requires of every type that declares a
// `detailPanel`. `mountFrontend` merges them at boot, the same door the
// `endpoint`, `dto` and `database-table` fragments already came through.

const tagsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tags',
  component: TagsRoute,
});

const todosRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/todos',
  component: TodosRoute,
});

const linksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/links',
  component: LinksIndexRoute,
});

const plansIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/plans',
  component: PlansIndexRoute,
});

const planDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/plans/$planPath',
  component: PlanRoute,
});

const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/onboarding',
  component: OnboardingPage,
  // M16: a fresh project (onboarding not completed) lands here from any route.
  staticData: { fullscreen: true, redirectIf: needsOnboarding },
});

// M31 ui-view `welcome-page`: a WORKSPACE route (2.1.58) — mounted outside the
// project prefix, in the workspace route frame (M50 `1bd92aq2`).
const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/welcome',
  component: WelcomePage,
  staticData: { routeKind: 'workspace' },
});

// M31 ui-view `create-project-page` (2.1.77): a WORKSPACE route — the page
// that creates a project or adds an existing directory, outside the project
// prefix, in the workspace route frame; not fullscreen.
const createProjectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/create-project',
  component: CreateProjectPage,
  staticData: { routeKind: 'workspace' },
});

// M26 ui-view `workspace-settings-page` (2.1.58): a WORKSPACE route — the
// settings page of the workspace, opened without a project; only the cards of
// scope `workspace` (M26 `m26route`).
const workspaceSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace/settings',
  component: WorkspaceSettingsPage,
  staticData: { routeKind: 'workspace' },
});

// M56 ui-view `workspace-shadows` (2.1.121): a WORKSPACE route — the shadows of
// the workspace's repository, outside the project prefix, in the workspace
// route frame (M50 `1bd92aq2`), which joins the event rooms of the projects.
const workspaceShadowsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace/shadows',
  validateSearch: workspaceShadowsSearch,
  component: WorkspaceShadowsRoute,
  staticData: { routeKind: 'workspace' },
});

// M28 ui-view `workspace-git` (2.1.158): a WORKSPACE route — the GIT page of
// the workspace's repository (state, Fetch / Sync ↓N / Push ↑N, History),
// outside the project prefix, in the workspace route frame (M50 `1bd92aq2`).
const workspaceGitRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace/git',
  component: WorkspaceGitRoute,
  staticData: { routeKind: 'workspace' },
});

// M54 ui-view `workspace-hosts` (2.1.161): a WORKSPACE route — the runner hosts
// of the workspace, outside the project prefix, in the workspace route frame
// (M50 `1bd92aq2`); M54 declares no event map for it, so no event invalidates it.
const workspaceHostsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace/hosts',
  component: WorkspaceHostsRoute,
  staticData: { routeKind: 'workspace' },
});

// M55 ui-view `workspace-runs` (2.1.124): a WORKSPACE route — the Remote Runs
// of the workspace, outside the project prefix, in the workspace route frame.
const workspaceRunsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace/runs',
  validateSearch: workspaceRunsSearch,
  component: WorkspaceRunsRoute,
  staticData: { routeKind: 'workspace' },
});

// M55 ui-view `workspace-run` (2.1.127): a WORKSPACE route — the page of one
// Remote Run; `$runId` is the full runId, percent-encoded in one segment.
const workspaceRunRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace/runs/$runId',
  component: WorkspaceRunRoute,
  staticData: { routeKind: 'workspace' },
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: SettingsRoute,
});

const releasesIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/releases',
  validateSearch: releasesSearch,
  component: ReleasesIndexRoute,
});

const releaseDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  // 2.1.11: the release name, percent-encoded in one segment (`team/v1` → `team%2Fv1`).
  path: '/releases/$name',
  component: ReleaseDetailRoute,
});

const briefsIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/briefs',
  component: BriefsIndexRoute,
});

const briefDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/briefs/$path',
  component: BriefDetailRoute,
});

const patchDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/patches/$path',
  component: PatchDetailRoute,
});

/**
 * 2.1.113 (M66 `k4f5501k`, `workflow-runs-list`, `workflow-run-page`): the
 * workflow run views — project routes registered directly (`trasa
 * bezpośrednia`). The runs root is a system root of every project, so the
 * routes need no capability.
 */
const workflowRunsIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workflow-runs',
  component: WorkflowRunsRoute,
});

const workflowRunDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workflow-runs/$id',
  component: WorkflowRunDetailRoute,
});

/**
 * 2.1.129 (M70 `7406yrvs`, ui-view `workflow-graph`): the workflow graph — a
 * plain project route registered directly, with the sidebar, not fullscreen.
 * In a project with the capability `workflow`, `/` navigates here replacing
 * the history entry (`HomeRedirect`, 2.2.18).
 * Without the capability the URL is the ordinary not-found
 * (`WorkflowGraphRoute`).
 */
const workflowGraphRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workflow',
  component: WorkflowGraphRoute,
});

/**
 * M33 phase 3: the host's STATIC routes — every route the host owns directly,
 * minus the de-hardcoded `/database-tables` routes (now a `RouteTreeFragment`).
 * Frozen and treated as immutable: `rebuildRouteTree` always rebuilds the tree
 * from this base + the current plugin routes, so re-mounting (hot-reload) never
 * accumulates stale routes. NOTE: intentionally NOT annotated `AnyRoute[]` — the
 * literal's inferred union type is what gives `createAppRouter` (and thus the
 * registered router) its statically-typed navigation.
 */
export const BASE_ROUTE_CHILDREN = Object.freeze([
  indexRoute,
  spaceRoute,
  legacyPageRedirectRoute,
  tagsRoute,
  todosRoute,
  linksRoute,
  plansIndexRoute,
  planDetailRoute,
  onboardingRoute,
  welcomeRoute,
  createProjectRoute,
  workspaceSettingsRoute,
  workspaceShadowsRoute,
  workspaceGitRoute,
  workspaceHostsRoute,
  workspaceRunsRoute,
  workspaceRunRoute,
  settingsRoute,
  releasesIndexRoute,
  releaseDetailRoute,
  briefsIndexRoute,
  briefDetailRoute,
  patchDetailRoute,
  workflowRunsIndexRoute,
  workflowRunDetailRoute,
  workflowGraphRoute,
]);

/** Whether a route declares itself a workspace route (L5 `tehej2wz`). */
function isWorkspaceRoute(route: AnyRoute): boolean {
  return (route.options as { staticData?: { routeKind?: string } }).staticData?.routeKind === 'workspace';
}

/**
 * M31 `eb95ery1` / M50 `1bd92aq2`: the routes THIS document mounts. A route is
 * a project route unless it declares `routeKind: 'workspace'`. A document with
 * an injected project (`/p/<id>/…`) mounts the project routes under the
 * project basepath and no workspace route — so `/welcome` and
 * `/workspace/settings` never appear under the prefix. A document without
 * one is served for a workspace route only and mounts the workspace routes at
 * `/` — no project route, since none of them has a project to read (plugin
 * routes neither: nothing mounts them there).
 */
export function routesForDocument<T extends AnyRoute>(routes: readonly T[], projectId: string): T[] {
  const wantWorkspace = !projectId;
  return routes.filter((r) => isWorkspaceRoute(r) === wantWorkspace);
}

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    // Stand the host up with ONLY the base routes; plugin routes are mounted
    // afterwards via `rebuildRouteTree` (see `mountFrontend`).
    routeTree: rootRoute.addChildren(routesForDocument(BASE_ROUTE_CHILDREN, PROJECT_ID)),
    context: { queryClient },
    defaultPreload: 'intent',
    /**
     * 0.2.2: distinguish "this route does not exist" from "this route has not
     * been contributed YET".
     *
     * Plugin frontends boot after first paint, so a hard refresh on a
     * plugin-contributed deep link — `/endpoints/foo`, `/dtos/bar`, and before
     * them `/database-tables/baz` — lands before its route exists. Rendering the
     * ordinary not-found there is wrong twice over: it tells the user a working
     * link is broken, and it does so for a page that becomes correct a moment
     * later. Wait out the boot instead, then let the router re-resolve.
     */
    defaultNotFoundComponent: PendingOrNotFound,
    // M31: a project document is served under /p/<project-id>/ — in-app routes
    // stay basepath-relative ('/space/$rootId/$', '/settings', …); a workspace
    // document (no project injected) mounts its routes at the root.
    basepath: PROJECT_ID ? `/p/${PROJECT_ID}` : '/',
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

/**
 * Holds a spinner while the plugin boot is in flight, then re-resolves the
 * current URL once. If the route still does not exist after the boot settled,
 * this falls through to the real not-found — a boot that failed must not leave a
 * permanent spinner.
 */
function PendingOrNotFound() {
  const [waiting, setWaiting] = useState(() => pluginBootPending());
  const router = useRouter();

  useEffect(() => {
    if (!waiting) return;
    let cancelled = false;
    void frontendPluginsBooted.then(() => {
      if (cancelled) return;
      setWaiting(false);
      // The route tree grew while this component was mounted; re-resolving the
      // same URL is what picks up the newly-mounted route.
      void router.invalidate();
    });
    return () => {
      cancelled = true;
    };
  }, [waiting, router]);

  if (waiting) {
    return (
      <RoutePane>
        <LoadingState lines={4} />
      </RoutePane>
    );
  }
  return <RouteNotFound />;
}

/** The ordinary not-found: the URL matches nothing, and nothing more is coming. */
function RouteNotFound() {
  const navigate = useNavigate();
  return (
    <RoutePane>
      <div className="flex-1 flex items-center justify-center px-10">
        <div className="max-w-md text-center" style={{ color: 'var(--c-muted)' }}>
          <div className="text-[15px] font-semibold mb-2" style={{ color: 'var(--c-ink)' }}>
            Page not found
          </div>
          <div className="text-[12.5px] mb-4" style={{ color: 'var(--c-subtle)' }}>
            This URL does not match any route in the app.
          </div>
          <button
            onClick={() => navigate({ to: '/' })}
            className="rounded-md px-3 py-1.5 text-[12.5px]"
            style={{ background: 'var(--c-accent)', color: '#fff' }}
          >
            Back to start
          </button>
        </div>
      </div>
    </RoutePane>
  );
}

/**
 * M33 phase 3: remount the router's route tree as BASE ∪ `pluginRoutes`. Centralizes
 * the TanStack-internal workaround: `router.update({ routeTree })` silently no-ops
 * when the `routeTree` reference is unchanged (and `addChildren` returns the same
 * `rootRoute`), so we rebuild the processed tree directly via
 * `setRoutes(buildRouteTree())` then `invalidate()` to re-match the current location.
 * Rebuilding from the frozen base each call makes it idempotent for hot-reload.
 */
export function rebuildRouteTree(router: AppRouter, pluginRoutes: AnyRoute[]): void {
  // The combined tree is dynamic (plugin routes leave the static route-tree type),
  // so this branch is deliberately untyped — `addChildren` only needs the runtime
  // route objects, and `setRoutes`/`invalidate` re-derive matching from them.
  // Plugin routes are project routes; only a project document mounts them:
  // `main.tsx` and the plugin boot skip `mountFrontend` without a project, and
  // the other callers (WS plugin reload, Settings → Entities refresh) run on a
  // project route only.
  rootRoute.addChildren([
    ...routesForDocument(BASE_ROUTE_CHILDREN, PROJECT_ID),
    ...pluginRoutes,
  ] as unknown as AnyRoute[]);
  router.setRoutes(router.buildRouteTree());
  void router.invalidate();
}

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
  /**
   * 0.2.110 M50 — full-screen routes. A route owner flags its route
   * `fullscreen`: the shell then renders no sidebar and no chat overlay. It may
   * also declare `redirectIf`, which the shell checks on mount, BEFORE it renders
   * the regular shell, so the regular view never flashes first.
   */
  interface StaticDataRouteOption {
    /**
     * 2.1.58 M50 `1bd92aq2` — the route's kind (L5 `tehej2wz`): absent = a
     * project route, mounted under the project prefix; `'workspace'` = a route
     * without a project, mounted outside the prefix in the workspace frame.
     */
    routeKind?: 'workspace';
    fullscreen?: boolean;
    redirectIf?: (config: ConfigResponse) => boolean;
  }
}

// M33 phase 3: exported for the transitional `database-table/routes.tsx` fragment.
export function RoutePane({ children }: { children: React.ReactNode }) {
  return (
    <main
      className="flex-1 flex flex-col min-w-0 h-full"
      style={{ background: 'var(--c-bg)' }}
    >
      {children}
    </main>
  );
}

/**
 * 0.1.96 multiroot: legacy `/pages/$` → `/space/<base root>/$`.
 *
 * 0.2.101: the target is the root carrying `builtin: true`, so the legacy link
 * keeps working in a project whose base root is called something else. While the
 * config is still loading there is no answer yet — render nothing rather than
 * redirect to a guess.
 */
function LegacyPageRedirect() {
  const { _splat } = useParams({ from: '/pages/$' });
  // 0.2.110: the section anchor survives the redirect — a plugin's
  // `openSection` has no root id and lands here with `#anchor-…`.
  const hash = useRouterState({ select: (s) => s.location.hash });
  const baseRootId = useBaseRootId();
  if (!baseRootId) return null;
  return (
    <Navigate
      to="/space/$rootId/$"
      params={{ rootId: baseRootId, _splat: _splat ?? '' }}
      hash={hash || undefined}
      replace
    />
  );
}

function PageRoute() {
  const { rootId, _splat } = useParams({ from: '/space/$rootId/$' });
  const path = _splat ?? '';
  // 0.2.113: a page whose space was renamed follows it to the new address.
  const renamedTo = useRenamedRoot(rootId);
  if (renamedTo) {
    return <Navigate to="/space/$rootId/$" params={{ rootId: renamedTo, _splat: path }} replace />;
  }
  return <PageRouteBody rootId={rootId} path={path} />;
}

function PageRouteBody({ rootId, path }: { rootId: string; path: string }) {
  const navigate = useNavigate();
  const pageView = usePageViewStore((s) => s.pageView);
  const setPageView = usePageViewStore((s) => s.setPageView);
  useEffect(() => {
    setPageView('editor');
  }, [rootId, path, setPageView]);
  const { data: config } = useConfig();
  const hasSources = hasSourcesSubject(config?.capabilities);
  // M02 `e16qvg1n` — the directory-default resolver: a path that is not a page
  // file but may name a folder of the tree opens that folder's `index.md`
  // (`index.mdx` without one). Only such a path reads the tree.
  const maybeFolder = !!path && !isMarkdownPath(path) && previewFileTypeOf(rootId, path) === 'markdown';
  const { data: tree } = usePages(maybeFolder ? rootId : null);
  const directoryDefault = useMemo(
    () => (maybeFolder && tree ? resolveDirectoryDefault(tree, path) : null),
    [maybeFolder, tree, path],
  );
  // M02 `4dcvgivu`: opening a page records it as `c4s:m02:last-page` — a folder
  // address on its way to its default page is not a page.
  usePersistLastPageOnOpen(rootId, directoryDefault ? null : path);
  const editorBridge = useMemo(
    () => ({
      openEntity: (type: EntityType, slug: string) => navigateToEntity(navigate, type, slug),
      // Same-root section jumps stay in the current root.
      openSection: (pagePath: string, anchor: string) =>
        navigateToSection(navigate, pagePath, anchor, rootId),
    }),
    [navigate, rootId]
  );
  if (directoryDefault) {
    return <Navigate to="/space/$rootId/$" params={{ rootId, _splat: directoryDefault }} replace />;
  }
  // M30: shared /space/$rootId/$ route branches by the node's `fileType` (2.1.23 — from the
  // root kind's file map, as the tree builds it, not the extension): `html` — any raw entry —
  // renders the read-only viewer, `markdown` the Tiptap editor. HtmlViewer has its own header.
  // 2.1.89 (M50 `l5editor`, `0p15a2js`): `code` — a `text` entry of the code
  // root — renders the read-only code preview (M62), only with the subject `sources`.
  if (previewFileTypeOf(rootId, path) === 'code' && hasSources) {
    return (
      <RoutePane>
        <CodeViewer key={`${rootId}/${path}`} rootId={rootId} path={path} />
      </RoutePane>
    );
  }
  if (previewFileTypeOf(rootId, path) === 'html') {
    return (
      <RoutePane>
        <HtmlViewer rootId={rootId} path={path} />
      </RoutePane>
    );
  }
  return (
    <RoutePane>
      <EditorToolbar rootId={rootId} path={path} />
      <EditorBridgeProvider bridge={editorBridge}>
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {pageView === 'history' ? (
            <PageVersionHistory rootId={rootId} path={path} onBack={() => setPageView('editor')} />
          ) : (
            <Editor
              key={`${rootId}/${path}`}
              rootId={rootId}
              path={path}
              onOpenEntity={editorBridge.openEntity}
              onOpenSection={editorBridge.openSection}
            />
          )}
        </div>
      </EditorBridgeProvider>
    </RoutePane>
  );
}

function TagsRoute() {
  return (
    <RoutePane>
      <TagsList />
    </RoutePane>
  );
}

function TodosRoute() {
  return (
    <RoutePane>
      <TodosList />
    </RoutePane>
  );
}

function LinksIndexRoute() {
  return (
    <RoutePane>
      <PageLinksList />
    </RoutePane>
  );
}

function ReleasesIndexRoute() {
  const { tab } = useSearch({ from: '/releases' });
  // Each history entry is a visit: the screen applies its `tab` again.
  const visit = useLocation({ select: (l) => l.state.__TSR_key });
  return (
    <RoutePane>
      <ReleasesPage tab={tab} visit={visit} />
    </RoutePane>
  );
}

function WorkspaceShadowsRoute() {
  const { ref, repoRoot, scope } = useSearch({ from: '/workspace/shadows' });
  const navigate = useNavigate();
  return (
    <RoutePane>
      <WorkspaceShadowsPage
        requestedRef={ref}
        requestedRepoRoot={repoRoot}
        requestedScope={scope}
        // 2.1.139 (ui-view `workspace-shadows` → „Filtr”): a filter entry writes
        // `scope`, `All` drops it — the history entry is replaced.
        onScopeChange={(next) =>
          void navigate({
            to: '/workspace/shadows',
            search: {
              ...(ref ? { ref } : {}),
              ...(repoRoot ? { repoRoot } : {}),
              ...(next ? { scope: next } : {}),
            },
            replace: true,
          })
        }
        // 2.1.121 (M56 mom65nly): an accepted shadow, and a rejected one with
        // `deleted` / `local-only`, leaves the URL (the entry is replaced);
        // 2.1.139: `scope` leaves with it. The picker keeps `scope`.
        onClearShadowRef={() =>
          void navigate({ to: '/workspace/shadows', search: repoRoot ? { repoRoot } : {}, replace: true })
        }
      />
    </RoutePane>
  );
}

function WorkspaceGitRoute() {
  return (
    <RoutePane>
      <WorkspaceGitPage />
    </RoutePane>
  );
}

function WorkspaceHostsRoute() {
  return (
    <RoutePane>
      <WorkspaceHostsPage />
    </RoutePane>
  );
}

function WorkspaceRunsRoute() {
  const { show } = useSearch({ from: '/workspace/runs' });
  const navigate = useNavigate();
  return (
    <RoutePane>
      <WorkspaceRunsPage
        show={show}
        // 2.1.127 (ui-view `workspace-runs` → „Filtr”): the toggle writes `?show`; All drops it.
        onShowChange={(next) =>
          void navigate({ to: '/workspace/runs', search: next ? { show: next } : {}, replace: true })
        }
      />
    </RoutePane>
  );
}

/** 2.1.127 (ui-view `workspace-run`): the page of one Remote Run, the FULL runId from the path. */
function WorkspaceRunRoute() {
  const { runId } = useParams({ from: '/workspace/runs/$runId' });
  return (
    <RoutePane>
      <WorkspaceRunPage key={runId} runId={runId} />
    </RoutePane>
  );
}

function ReleaseDetailRoute() {
  const { name } = useParams({ from: '/releases/$name' });
  return (
    <RoutePane>
      <ReleaseDetail name={name} />
    </RoutePane>
  );
}

/**
 * 2.1.176 (M10 `sr593wes`) — the plans list and plan page exist only in a
 * project with the capability `plans`; elsewhere their URLs are the ordinary
 * not-found (`useHasPlans`).
 */
function PlansIndexRoute() {
  if (!useHasPlans()) return <RouteNotFound />;
  return (
    <RoutePane>
      <PlansListPage />
    </RoutePane>
  );
}

/**
 * 2.1.77 (M21 `dcagtfpe`) — the brief list and brief detail views exist only
 * in a project with the capability `briefs`; without it their URLs are the
 * ordinary not-found (`useHasBriefs`). 2.1.121 (M23 `iifnvhtu`): the patch
 * detail view requires `pages` instead (`useHasPages`).
 */

function BriefsIndexRoute() {
  if (!useHasBriefs()) return <RouteNotFound />;
  return (
    <RoutePane>
      <BriefsList />
    </RoutePane>
  );
}

/**
 * 2.1.129 (M70 `7406yrvs`) — the workflow graph exists only in a project with
 * the capability `workflow`; elsewhere `/workflow` is the ordinary not-found and
 * the description is never requested. The capability reads as absent until the
 * config is read, so the route waits for it instead of flashing not-found.
 */
function WorkflowGraphRoute() {
  const { hasWorkflow, loading } = useHasWorkflow();
  if (loading) return null;
  if (!hasWorkflow) return <RouteNotFound />;
  // 2.1.129 (M69): the `empty` state carries the template choice and the link „Start without a template”.
  return <WorkflowGraphView emptyContent={<WorkflowTemplatePicker />} />;
}

function WorkflowRunsRoute() {
  return (
    <RoutePane>
      <WorkflowRunsList />
    </RoutePane>
  );
}

function WorkflowRunDetailRoute() {
  const { id } = useParams({ from: '/workflow-runs/$id' });
  return (
    <RoutePane>
      <WorkflowRunPage key={id} id={id} />
    </RoutePane>
  );
}

function BriefDetailRoute() {
  const hasBriefs = useHasBriefs();
  const { path } = useParams({ from: '/briefs/$path' });
  if (!hasBriefs) return <RouteNotFound />;
  // path comes URL-encoded (encodeBriefPath splits on '/'); decode each segment.
  const decoded = path.split('/').map(decodeURIComponent).join('/');
  return (
    <main className="flex-1 flex flex-col min-w-0 h-full" style={{ background: 'var(--c-bg)' }}>
      <BriefDetail key={decoded} briefPath={decoded} />
    </main>
  );
}

function PatchDetailRoute() {
  const hasPages = useHasPages();
  const { path } = useParams({ from: '/patches/$path' });
  if (!hasPages) return <RouteNotFound />;
  // path comes URL-encoded (encodePatchPath splits on '/'); decode each segment.
  const decoded = path.split('/').map(decodeURIComponent).join('/');
  return (
    <main className="flex-1 flex flex-col min-w-0 h-full" style={{ background: 'var(--c-bg)' }}>
      <PatchDetail key={decoded} patchPath={decoded} />
    </main>
  );
}

function SettingsRoute() {
  return (
    <RoutePane>
      <SettingsPage />
    </RoutePane>
  );
}

function PlanRoute() {
  const hasPlans = useHasPlans();
  const { planPath } = useParams({ from: '/plans/$planPath' });
  // A plan's `<section_ref>` resolves into the BASE page root (0.2.101: by flag,
  // not by the literal `pages`). Null while the config loads — the bridge below
  // simply does not navigate until it is known.
  const baseRootId = useBaseRootId();
  // Mirrors BriefDetailRoute's defensive decode (encodeArtifactPath encodes
  // per-segment; plan paths are flat/single-segment, so one decode suffices).
  const decoded = decodeURIComponent(planPath);
  const navigate = useNavigate();
  const bridge = useMemo(
    () => ({
      openEntity: (type: EntityType, slug: string) => navigateToEntity(navigate, type, slug),
      openSection: (pagePath: string, anchor: string) => {
        if (baseRootId) navigateToSection(navigate, pagePath, anchor, baseRootId);
      },
    }),
    [navigate, baseRootId]
  );
  if (!hasPlans) return <RouteNotFound />;
  return (
    <main
      className="flex-1 flex flex-col min-w-0 h-full"
      style={{ background: 'var(--c-bg)' }}
    >
      <EditorBridgeProvider bridge={bridge}>
        <PlanPage key={decoded} planPath={decoded} />
      </EditorBridgeProvider>
    </main>
  );
}

