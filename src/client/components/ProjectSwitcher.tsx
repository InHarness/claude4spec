import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { ChevronsUpDown, Check, Plus } from 'lucide-react';
import { PROJECT_ID, PROJECT_TYPE } from '../lib/api-core.js';

import { Skeleton } from '../ui/Skeleton.js';
import { useWorkspace } from '../hooks/useWorkspace.js';
import { navigateDocument } from '../lib/document-nav.js';
import { compareProjectNames } from '../../shared/project-order.js';
import type { WorkspaceProject } from '../lib/workspace.js';

/** A primary-button click with no modifier — the only click the switcher takes over. */
function isPlainClick(e: ReactMouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/**
 * M31: workspace project switcher — the `Nagłówek` slot entry of the PROJECT
 * route (sidebar header); the workspace route frame carries
 * `WorkspaceHeaderEntry` instead (ASSUMPTION:dev-0701). Lists
 * `GET /api/workspace` projects through the shared `useWorkspace()` query
 * (workspace scope, NOT the project-prefixed apiFetch), fetched when the
 * popover opens and refreshed on every open; picking one does a
 * full reload to `/p/<id>/`, required because PROJECT_ID / API_BASE /
 * PROJECT_SCOPE / router basepath are module-load constants. 2.1.77 (M31
 * `m31l5001` Sloty): the action "Add project to workspace" navigates to the
 * workspace route `/create-project` with a document reload, the same way as a
 * project switch.
 *
 * 2.1.150 (M31 `m31l5001` Sloty): the list holds only the projects of the
 * current project's type (`PROJECT_TYPE`, the type copy in the project record),
 * of a type the current version knows, alphabetically by name
 * ({@link compareProjectNames}, M31 `so413fxj`) — no type groups, no headers.
 * An option shows only the project name, without its directory; the current
 * project is highlighted. "Add project to workspace" carries the current type:
 * `/create-project?type=<slug>`.
 *
 * 2.1.158 (M31 `m31l5001` Sloty): the entry shows neither the current
 * project's directory nor an action opening it in the file manager; `cwdPath`
 * only feeds the name fallback when the config carries no name.
 *
 * 2.2.18 (L5 `tehej2wz`, M31 `m31l5001` Sloty): an option and "Add project to
 * workspace" are real links (`<a href>`), not buttons with a navigating
 * onClick. A plain left click keeps the document reload (`preventDefault` +
 * {@link navigateDocument}); a click with Cmd/Ctrl/Shift/Alt or another button
 * than the primary one is left to the browser — new tab, new window, context
 * menu with the link actions.
 */
export function ProjectSwitcher({
  projectName,
  cwdPath,
  loading = false,
}: {
  projectName: string | null;
  cwdPath: string;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Fetched only while open; each open refetches the (stale) shared entry.
  const { data: workspace } = useWorkspace({ enabled: open });
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Long workspaces scroll — bring the current project into view on open.
  useEffect(() => {
    if (!open || !workspace) return;
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [open, workspace]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const ready = !!workspace;
  // Only the current type's projects; a type the current version does not know
  // (no `projectTypeName`) is left out altogether.
  const options: WorkspaceProject[] = (workspace?.projects ?? [])
    .filter((p) => p.projectType === PROJECT_TYPE && p.projectTypeName != null)
    .sort(compareProjectNames);

  const renderOption = (p: WorkspaceProject) => {
    const current = p.id === PROJECT_ID;
    return (
      <a
        key={p.id}
        href={`/p/${p.id}/`}
        role="option"
        aria-selected={current}
        title={p.name}
        onClick={(e) => {
          // Cmd/Ctrl/Shift-click and non-primary buttons stay with the browser.
          if (!isPlainClick(e)) return;
          e.preventDefault();
          if (current) {
            setOpen(false);
            return;
          }
          // Full reload — module-load constants must re-initialize.
          navigateDocument(`/p/${p.id}/`);
        }}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-left"
        style={{
          color: 'var(--c-ink)',
          background: current ? 'var(--c-hair)' : 'transparent',
        }}
      >
        <span className="flex-1 min-w-0 block text-[12.5px] font-medium truncate">{p.name}</span>
        {current ? <Check size={12} style={{ color: 'var(--c-accent)', flexShrink: 0 }} /> : null}
      </a>
    );
  };

  const displayName = projectName ?? (cwdPath.split('/').filter(Boolean).pop() ?? cwdPath);
  const toggle = () => setOpen((v) => !v);
  const addProjectHref = `/create-project?type=${encodeURIComponent(PROJECT_TYPE)}`;

  return (
    <div ref={rootRef} className="relative flex-1 min-w-0">
      {loading ? (
        <div className="w-full flex items-center gap-1">
          <span className="flex-1 min-w-0 py-0.5">
            <Skeleton width="60%" height={11} />
          </span>
          <ChevronsUpDown size={12} style={{ color: 'var(--c-subtle)', flexShrink: 0 }} />
        </div>
      ) : (
        <div className="w-full flex items-center gap-1">
          <span className="flex-1 min-w-0">
            <button
              type="button"
              onClick={toggle}
              className="block w-full text-left text-[13px] font-semibold tracking-tight truncate"
              title={displayName}
              aria-haspopup="listbox"
              aria-expanded={open}
            >
              {displayName}
            </button>
          </span>
          <button type="button" onClick={toggle} aria-label="Switch project">
            <ChevronsUpDown size={12} style={{ color: 'var(--c-subtle)', flexShrink: 0 }} />
          </button>
        </div>
      )}

      {open ? (
        <div
          role="listbox"
          className="absolute left-0 top-full z-50 mt-1 w-64 flex flex-col rounded-md py-1 shadow-lg"
          style={{
            background: 'var(--c-card)',
            border: '1px solid var(--c-hair-strong)',
            // Bounded so every project and "Add project to workspace" stay reachable in large workspaces.
            maxHeight: 'min(420px, calc(100dvh - 80px))',
          }}
        >
          <div
            className="shrink-0 px-3 py-1 text-[10px] font-medium uppercase tracking-wide"
            style={{ color: 'var(--c-subtle)' }}
          >
            {workspace ? `Workspace · ${workspace.name}` : 'Workspace'}
          </div>
          <div ref={listRef} data-testid="project-switcher-list" className="flex-1 min-h-0 overflow-y-auto">
            {!ready
              ? [0, 1, 2].map((i) => (
                  <div key={`sk-${i}`} className="flex items-center gap-2 px-3 py-1.5">
                    <span className="flex-1 min-w-0">
                      <Skeleton width="55%" height={11} />
                    </span>
                  </div>
                ))
              : null}
            {ready ? options.map(renderOption) : null}
            {ready && options.length === 0 ? (
              <div className="px-3 py-1.5 text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
                No projects registered.
              </div>
            ) : null}
          </div>
          <div className="shrink-0 my-1" style={{ borderTop: '1px solid var(--c-hair)' }} />
          <a
            href={addProjectHref}
            onClick={(e) => {
              // Cmd/Ctrl/Shift-click and non-primary buttons stay with the browser.
              if (!isPlainClick(e)) return;
              e.preventDefault();
              setOpen(false);
              // Workspace route, outside the project prefix — a document reload,
              // with the current project's type preselected.
              navigateDocument(addProjectHref);
            }}
            className="shrink-0 w-full flex items-center gap-2 px-3 py-1.5 text-left text-[12.5px]"
            style={{ color: 'var(--c-muted)' }}
          >
            <Plus size={12} style={{ flexShrink: 0 }} />
            Add project to workspace
          </a>
        </div>
      ) : null}

    </div>
  );
}
