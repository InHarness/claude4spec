import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch } from './lib/api-core.js';
import { Outlet, useMatches, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { ChatEdgeAffordance } from './components/ChatEdgeAffordance.js';
import { ChatOverlay } from './chat/ChatOverlay.js';
import { ThreadListProvider } from './chat/ThreadListContext.js';
import { ResizeHandle } from './components/ResizeHandle.js';
import { Sidebar } from './components/Sidebar.js';
import { useFileWatcher } from './hooks/useFileWatcher.js';
import { usePages } from './hooks/usePages.js';
import { useNewPageAction } from './hooks/useNewPage.js';
import { useEntityCounts } from './hooks/useEntityCounts.js';
import { useTodosCounts } from './hooks/useTodos.js';
import { usePageLinksCounts } from './hooks/usePageLinks.js';
import { PopoverHost } from './ui/Popover.js';
import { ModalHost } from './ui/ModalHost.js';
import { useRegistryVersion } from './core/plugin-host/useRegistryVersion.js';
import { IndexStaleBanner } from './components/IndexStaleBanner.js';
import { ToastHost } from './ui/ToastHost.js';
import { TrustPluginsGate } from './components/TrustPluginsModal.js';
import { usePersistedSidebarOpen, usePersistedWidth, useTheme } from './state/tweaks.js';
import { closeSidebarSideMenu, isSidebarSideMenuOpen } from './components/shell/SidebarSideMenu.js';
import { NARROW_BACKDROP_Z, NARROW_OVERLAY_Z, useNarrowWindow } from './hooks/useNarrowWindow.js';
import { useChatStore } from './state/chat.js';
import { useBaseRootId, useConfig } from './hooks/useConfig.js';
import { countFiles } from '../shared/page-files.js';
import { WorkspaceFrame } from './components/shell/WorkspaceFrame.js';
import { SIDEBAR_TOGGLE_ID, TYPE_RAIL_WIDTH, TypeRail } from './components/workspace/TypeRail.js';

export function RootLayout() {
  // M50 `1bd92aq2`: the route's kind is declared by its owner
  // (`staticData.routeKind`, L5 `tehej2wz`); a workspace route has no project
  // and gets the workspace frame instead of the project shell.
  const isWorkspaceRoute = useMatches({
    select: (ms) => ms.some((m) => m.staticData?.routeKind === 'workspace'),
  });

  // The window hosts sit beside whichever shell renders, at a fixed position
  // in the tree: switching shells (onboarding → main, a config refetch error)
  // must not unmount them, or an open window vanishes with its promise unsettled.
  return (
    <>
      {isWorkspaceRoute ? <WorkspaceFrame /> : <ProjectShell />}
      <WindowHosts />
    </>
  );
}

/** The shell of a project route: everything below reads the injected project. */
function ProjectShell() {
  const navigate = useNavigate();
  const router = useRouter();
  const { data: config, isError, error, refetch } = useConfig();
  // M50: "full-screen" is a flag the owning module puts on its route
  // (`staticData.fullscreen`), not a path list the shell knows.
  const isFullscreen = useMatches({ select: (ms) => ms.some((m) => m.staticData?.fullscreen) });
  // M50 pre-mount redirect: the first full-screen route whose owner's
  // `redirectIf` holds for this config. Evaluated during render, before the
  // regular shell mounts, so the editor never flashes ahead of e.g. onboarding.
  const redirectTo = config && !isFullscreen
    ? Object.values(router.routesById).find((r) => r.options.staticData?.redirectIf?.(config))?.fullPath
    : undefined;

  useEffect(() => {
    if (redirectTo) navigate({ to: redirectTo as never, replace: true });
  }, [redirectTo, navigate]);

  useEffect(() => {
    document.title = config?.name ? `${config.name} | claude4spec` : 'claude4spec';
  }, [config?.name]);

  return (
    <ShellBody
      isFullscreen={isFullscreen}
      isError={isError}
      error={error}
      onRetry={() => void refetch()}
      redirectPending={!!redirectTo}
      projectName={config?.name ?? null}
    />
  );
}

function ShellBody({
  isFullscreen,
  isError,
  error,
  onRetry,
  redirectPending,
  projectName,
}: {
  isFullscreen: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  redirectPending: boolean;
  projectName: string | null;
}) {
  // Minimalny shell trasy pelnoekranowej projektu (onboarding): bez szyny,
  // sidebara, chatu i watchera (M50 `4dsclic8`). Trasy workspace'u (`/welcome`) maja wlasna rame
  // (`WorkspaceFrame`) i tu nie trafiaja.
  if (isFullscreen) {
    return (
      <div
        className="h-full w-full"
        style={{ background: 'var(--c-bg)', color: 'var(--c-ink)' }}
      >
        <Outlet />
      </div>
    );
  }

  // The build failure that used to deadlock the whole project (stale
  // config.json slug) is now soft-failed server-side, but any other build
  // failure still surfaces as PROJECT_BUILD_FAILED — show it instead of
  // silently falling through to MainShell with `config` undefined.
  if (isError) return <ProjectLoadError error={error} onRetry={onRetry} />;

  // A pending full-screen redirect renders nothing: the navigation above lands
  // on the next commit, and the regular shell must not paint in between.
  if (redirectPending) return null;

  return <MainShell projectName={projectName} />;
}

/**
 * 0.2.110 M50 — the three window hosts, mounted ONCE per shell at the app root.
 * Every window in the app is a named `kind` opened through one of the facades
 * (`openPopover` / `openModal` / `confirmDestructive` / `toast`).
 */
function WindowHosts() {
  return (
    <>
      <PopoverHost />
      <ModalHost />
      <ToastHost />
    </>
  );
}

function ProjectLoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const message =
    error instanceof ApiError && error.code === 'PROJECT_BUILD_FAILED'
      ? error.message
      : 'Could not load this project.';
  return (
    <div
      className="h-full w-full flex items-center justify-center"
      style={{ background: 'var(--c-bg)', color: 'var(--c-ink)' }}
    >
      <div className="flex flex-col items-center gap-3 max-w-md px-6 text-center">
        <p className="text-[13px]">{message}</p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md px-3 py-1.5 text-[12px] font-medium"
          style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
        >
          Retry
        </button>
      </div>
    </div>
  );
}

/** The id of the sidebar column, named by the rail's sidebar button (`aria-controls`). */
const SIDEBAR_COLUMN_ID = 'shell-sidebar';

function MainShell({ projectName }: { projectName: string | null }) {
  // The shell (sidebar, chat overlay) reads the plugin registry at render time.
  // Re-render when a plugin frontend registers — the boot is non-blocking and
  // settles after the first paint. Registry changes are rare; this is cheap.
  useRegistryVersion();
  // M26 §7 — mount the theme hook here for its side-effects (subscribes to
  // OS-level `prefers-color-scheme` changes, toggles the `.dark` class on
  // <html>). The selectable UI lives in /workspace/settings → Appearance.
  useTheme();
  const [sidebarW, setSidebarW] = usePersistedWidth('sidebar', 300);
  // M50 `8h2a734u`: the sidebar is expanded or hidden, remembered in the
  // global `c4s:shell:sidebar-open`. Hiding removes the column (the outlet
  // takes its width) and closes an open sidebar side menu; expanding again
  // restores the width from `c4s:shell:sidebar-width`.
  const [sidebarOpen, setSidebarOpen] = usePersistedSidebarOpen();
  // M50 `8h2a734u` („Wąskie okno”): below 768 px the expanded sidebar is an
  // overlay over the outlet. Its state is NOT persisted and never touches the
  // wide window's `c4s:shell:sidebar-open`; a project route opens with it hidden.
  const narrow = useNarrowWindow();
  const [overlayOpen, setOverlayOpen] = useState(false);
  const chatOpen = useChatStore((s) => s.chatOpen);
  const effectiveOpen = narrow ? overlayOpen : sidebarOpen;

  const hideOverlay = useCallback(() => {
    closeSidebarSideMenu();
    setOverlayOpen(false);
  }, []);

  const toggleSidebar = useCallback(() => {
    if (narrow) {
      if (overlayOpen) {
        hideOverlay();
      } else {
        // At most one of sidebar overlay and chat overlay is open at a time.
        useChatStore.getState().setChatOpen(false);
        setOverlayOpen(true);
      }
      return;
    }
    if (sidebarOpen) closeSidebarSideMenu();
    setSidebarOpen(!sidebarOpen);
  }, [narrow, overlayOpen, hideOverlay, sidebarOpen, setSidebarOpen]);

  // Crossing the threshold either way drops the overlay: narrowing hides the
  // sidebar (the remembered wide state stays), widening hands the sidebar back
  // to `c4s:shell:sidebar-open`.
  useEffect(() => {
    closeSidebarSideMenu();
    setOverlayOpen(false);
  }, [narrow]);

  // Opening the chat overlay hides the sidebar overlay.
  useEffect(() => {
    if (chatOpen) setOverlayOpen(false);
  }, [chatOpen]);

  // Every route change — path or params, whatever caused it — hides the overlay.
  const routeKey = useRouterState({ select: (s) => `${s.location.pathname}?${s.location.searchStr}` });
  useEffect(() => {
    setOverlayOpen(false);
  }, [routeKey]);

  useEffect(() => {
    if (!narrow || !overlayOpen) return;
    // A click on a link to the current route changes no route: hide anyway.
    // A modified click (new tab) leaves this tab as it is. Router links prevent
    // the default navigation, so `defaultPrevented` is not consulted.
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.('a[href]');
      if (link) hideOverlay();
    };
    // Esc (capture, before the side menu's own handler): with a side menu or a
    // window open, that one closes first; otherwise the overlay hides and focus
    // goes back to the rail's sidebar button (`l5pkeysm`).
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isSidebarSideMenuOpen() || document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      hideOverlay();
      document.getElementById(SIDEBAR_TOGGLE_ID)?.focus();
    };
    document.addEventListener('click', onClick);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [narrow, overlayOpen, hideOverlay]);
  const rootRef = useRef<HTMLDivElement>(null);
  // The sidebar column's own box: the drag measures the width from its left
  // edge, so the rail before it (M50 `8h2a734u`) never counts into the
  // sidebar width (`c4s:shell:sidebar-width`).
  const sidebarColRef = useRef<HTMLDivElement>(null);

  useFileWatcher();

  // 0.2.101: the header's page count and the "new page" action target the BASE
  // root, found by its `builtin` flag rather than by the literal `'pages'`.
  const baseRootId = useBaseRootId();
  const { data: tree = [] } = usePages(baseRootId);
  // Sidebar ELEMENTS badges: one light aggregate instead of five full entity lists.
  const { data: entityCounts } = useEntityCounts();
  const { data: todoCounts } = useTodosCounts();
  const { data: pageLinkCounts } = usePageLinksCounts();

  const { cwd: cwdPath, loading: cwdLoading } = useCwdLabel();
  const headerLoading = projectName === null || cwdLoading;
  const pageCount = countFiles(tree);

  const onSidebarDrag = useCallback(
    (x: number) => {
      const rect = sidebarColRef.current?.getBoundingClientRect();
      if (!rect) return;
      const w = Math.max(220, Math.min(540, x - rect.left));
      setSidebarW(w);
    },
    [setSidebarW]
  );

  // 2.1.17: the same action as the sidebar's `+` — always into the base root.
  const newPage = useNewPageAction();
  const handleNewPage = useCallback(async () => {
    const rect = rootRef.current?.getBoundingClientRect();
    await newPage({ x: (rect?.left ?? 0) + 40, y: (rect?.top ?? 0) + 80 });
  }, [newPage]);

  useEffect(() => {
    const onNewPage = () => {
      void handleNewPage();
    };
    window.addEventListener('c4s:new-page', onNewPage);
    return () => window.removeEventListener('c4s:new-page', onNewPage);
  }, [handleNewPage]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        useChatStore.getState().toggleChat();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <ThreadListProvider>
    {/*
      * 0.2.77 — the column wrapper exists for exactly one child: the global
      * staleness bar, the single recorded exception to "nothing is rendered above
      * the flex-row". The flex-row below is unchanged and still owns the whole
      * remaining height; the bar renders `null` in every state but a GLOBAL
      * marking, so in normal operation this wrapper adds nothing at all.
      */}
    <div className="h-full w-full flex flex-col" style={{ color: 'var(--c-ink)' }}>
    <IndexStaleBanner />
    <div
      ref={rootRef}
      className="relative flex-1 min-h-0 w-full flex"
    >
      {/* M50 `8h2a734u` — Szyna | Sidebar | Outlet | ChatOverlay: the rail is
        * the first column, fixed width, no resize handle. */}
      <TypeRail
        route="project"
        sidebar={{ open: effectiveOpen, onToggle: toggleSidebar, controlsId: SIDEBAR_COLUMN_ID }}
      />
      {narrow && overlayOpen ? (
        // The dimmed content under the overlay; a tap on it hides the sidebar.
        // It starts after the rail, which stays uncovered.
        <div
          aria-hidden="true"
          data-testid="shell-sidebar-backdrop"
          onClick={hideOverlay}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: TYPE_RAIL_WIDTH,
            right: 0,
            zIndex: NARROW_BACKDROP_Z,
            background: 'rgba(0,0,0,0.4)',
          }}
        />
      ) : null}
      {effectiveOpen ? (
      <>
      <div
        ref={sidebarColRef}
        id={SIDEBAR_COLUMN_ID}
        style={
          narrow
            ? // Over the outlet, next to the rail, under popovers/modals/toasts
              // (`z-popover` 1100 and up), no wider than the window minus the rail.
              {
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: TYPE_RAIL_WIDTH,
                width: sidebarW,
                maxWidth: `calc(100vw - ${TYPE_RAIL_WIDTH}px)`,
                zIndex: NARROW_OVERLAY_Z,
              }
            : { width: sidebarW, flexShrink: 0 }
        }
        className="flex"
        data-testid="shell-sidebar-column"
        data-overlay={narrow ? 'true' : undefined}
      >
        <Sidebar
          width={narrow ? '100%' : sidebarW}
          cwdPath={cwdPath}
          projectName={projectName}
          headerLoading={headerLoading}
          tree={tree}
          pageCount={pageCount}
          entityCounts={entityCounts ?? {}}
          todoCount={todoCounts?.total ?? 0}
          todoCountByPath={todoCounts?.byPath ?? {}}
          brokenLinkCount={pageLinkCounts?.brokenLinkCount ?? 0}
          unresolvedMentionCount={pageLinkCounts?.unresolvedMentionCount ?? 0}
        />
      </div>
      {narrow ? null : <ResizeHandle onDrag={onSidebarDrag} />}
      </>
      ) : null}

      <Outlet />

      <ChatEdgeAffordance />
      <ChatOverlay />
      <TrustPluginsGate />
    </div>
    </div>
    </ThreadListProvider>
  );
}


function useCwdLabel(): { cwd: string; loading: boolean } {
  const [cwd, setCwd] = useState('workspace');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    apiFetch('/api/meta')
      .then((r) => r.json())
      .then((d: { cwd?: string }) => d.cwd && setCwd(d.cwd))
      .catch((err) => console.warn('[cwd] failed to load /api/meta', err))
      .finally(() => setLoading(false));
  }, []);
  return { cwd, loading };
}

