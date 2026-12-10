import { useCallback, useEffect, useRef, useState } from 'react';
import { CornerLeftUp, Folder, FolderPlus } from 'lucide-react';
import type {
  CreateDirectoryRequest,
  CreateDirectoryResponse,
  DirectoryListingResponse,
} from '../../shared/workspace-fs.js';

/**
 * HOST-INTERNAL COMPONENT (2.1.77, Host UI Kit slice of M31 `j6b1z37u`, owner
 * M31): the server-side directory list. One implementation, unpublished to
 * plugins, duplicating no catalog anatomy. Consumers in the host: the
 * create-project page (ui-view `create-project-page`, in the page body, no
 * window) and `DirectoryPickerModal`. It is not a catalog entry, so it lives
 * outside `host-ui-kit/`.
 *
 * `GET /api/workspace/fs` lists ONLY subdirectories under `path` (files and
 * hidden directories skipped); absent `path` starts where the server says. It
 * deals in ABSOLUTE, canonical host paths. The selection is the
 * currently-browsed folder (drill into it), reported via `onCwdChange` on every
 * successful navigation (initial load included), together with the listing.
 *
 * 2.1.134 — the contract:
 * - **Boundary.** The optional `boundary` is passed as the `boundary` query of
 *   every listing (and in the body of `New folder`). The list computes no
 *   boundary itself: going up follows the listing's `parent` and is disabled
 *   when the server answers `parent: null`.
 * - **`New folder`.** A name field and `POST /api/workspace/fs` in the current
 *   directory; on success the list enters the new directory, which makes it the
 *   selection.
 * - **Inline errors.** Path and registration errors (ENOENT, EACCES,
 *   `PROJECT_PATH_*` passed in as `error`) and the listing refusal
 *   `FS_PATH_OUTSIDE_BOUNDARY` stand UNDER THE LIST, never as a toast; the
 *   errors of `New folder` (`FS_NAME_INVALID`, `FS_ENTRY_EXISTS`,
 *   `FS_PATH_OUTSIDE_BOUNDARY`, …) stand UNDER THE NAME FIELD.
 *
 * `initialPath` seeds the first listing (undefined → the server's start). When
 * it cannot be listed and a `boundary` is set, the list falls back to the
 * boundary, keeping the refusal visible. `disabled` freezes navigation (e.g.
 * while a registration is in flight).
 */

export interface DirectoryListProps {
  onCwdChange?: (absPath: string, listing: DirectoryListingResponse) => void;
  initialPath?: string;
  /** The boundary of the listing, passed to the server as `boundary`; absent = the workspace boundary. */
  boundary?: string;
  /** A consumer's error about the selected directory, shown under the list. */
  error?: string | null;
  disabled?: boolean;
}

type ErrorBody = { error?: { code?: string; message?: string } };

export function DirectoryList({ onCwdChange, initialPath, boundary, error, disabled }: DirectoryListProps) {
  const [listing, setListing] = useState<DirectoryListingResponse | null>(null);
  const [browseError, setBrowseError] = useState<string | null>(null);
  // `New folder`: the form is open while `newName` is a string.
  const [newName, setNewName] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // Refs so `browse` stays referentially stable regardless of inline props.
  const onCwdChangeRef = useRef(onCwdChange);
  onCwdChangeRef.current = onCwdChange;
  const boundaryRef = useRef(boundary);
  boundaryRef.current = boundary;

  /**
   * Browse a directory; `undefined` path → the server's start directory.
   * Resolves `false` when the listing was refused. `keepError` leaves the
   * current refusal on screen (the fallback after a failed initial listing).
   */
  const browse = useCallback((path?: string, keepError = false): Promise<boolean> => {
    if (!keepError) setBrowseError(null);
    const params: string[] = [];
    if (path != null) params.push(`path=${encodeURIComponent(path)}`);
    if (boundaryRef.current != null) params.push(`boundary=${encodeURIComponent(boundaryRef.current)}`);
    const qs = params.length > 0 ? `?${params.join('&')}` : '';
    return fetch(`/api/workspace/fs${qs}`)
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as (DirectoryListingResponse & ErrorBody) | null;
        if (!r.ok || !body || !('path' in body)) {
          setBrowseError(body?.error?.message ?? `HTTP ${r.status}`);
          return false;
        }
        setListing(body);
        setNewName(null);
        setCreateError(null);
        onCwdChangeRef.current?.(body.path, body);
        return true;
      })
      .catch(() => {
        setBrowseError('Request failed — is the server still running?');
        return false;
      });
  }, []);

  useEffect(() => {
    let live = true;
    void browse(initialPath).then((ok) => {
      // A start that cannot be listed falls back to the boundary itself.
      if (!ok && live && initialPath != null && boundaryRef.current != null) {
        void browse(boundaryRef.current, true);
      }
    });
    return () => {
      live = false;
    };
  }, [browse, initialPath, boundary]);

  async function createFolder() {
    if (!listing || newName == null || creating) return;
    setCreating(true);
    setCreateError(null);
    const request: CreateDirectoryRequest = { path: listing.path, name: newName.trim() };
    if (boundary != null) request.boundary = boundary;
    try {
      const r = await fetch('/api/workspace/fs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      const body = (await r.json().catch(() => null)) as (Partial<CreateDirectoryResponse> & ErrorBody) | null;
      if (!r.ok || !body?.path) {
        setCreateError(body?.error?.message ?? body?.error?.code ?? `HTTP ${r.status}`);
        return;
      }
      // Enter the new directory: it becomes the selection.
      const entered = await browse(body.path);
      if (!entered) setNewName(null);
    } catch {
      setCreateError('Request failed — is the server still running?');
    } finally {
      setCreating(false);
    }
  }

  const errors = [browseError, error ?? null].filter((e): e is string => !!e);
  const formOpen = newName != null;

  return (
    <div data-testid="directory-list">
      <div className="rounded-md overflow-hidden" style={{ border: '1px solid var(--c-hair)' }}>
        <div
          data-testid="directory-list-path"
          className="px-2.5 py-1.5 text-[11px] font-mono truncate"
          style={{
            background: 'var(--c-panel)',
            color: 'var(--c-subtle)',
            borderBottom: '1px solid var(--c-hair)',
            direction: 'rtl',
            textAlign: 'left',
          }}
          title={listing?.path ?? 'loading…'}
        >
          {listing?.path ?? 'loading…'}
        </div>
        <div className="max-h-52 overflow-y-auto">
          {listing ? (
            <button
              type="button"
              data-testid="directory-list-up"
              aria-label="Parent directory"
              disabled={disabled || listing.parent == null}
              onClick={() => {
                if (listing.parent != null) void browse(listing.parent);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] disabled:opacity-50"
              style={{ color: 'var(--c-muted)' }}
            >
              <CornerLeftUp size={12} style={{ flexShrink: 0 }} />
              ..
            </button>
          ) : null}
          {(listing?.entries ?? []).map((e) => (
            <button
              key={e.path}
              type="button"
              disabled={disabled}
              onClick={() => void browse(e.path)}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] disabled:opacity-50"
              style={{ color: 'var(--c-ink)' }}
            >
              <Folder size={12} style={{ color: 'var(--c-accent)', flexShrink: 0 }} />
              <span className="truncate">{e.name}</span>
            </button>
          ))}
          {listing && listing.entries.length === 0 ? (
            <div className="px-2.5 py-2 text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
              No subdirectories here.
            </div>
          ) : null}
        </div>
        {listing ? (
          <div className="px-2.5 py-1.5" style={{ borderTop: '1px solid var(--c-hair)' }}>
            {formOpen ? (
              <form
                data-testid="new-folder-form"
                className="flex items-center gap-2"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  void createFolder();
                }}
              >
                <input
                  type="text"
                  data-testid="new-folder-name"
                  aria-label="New folder name"
                  autoFocus
                  value={newName}
                  disabled={disabled || creating}
                  onChange={(ev) => {
                    setNewName(ev.target.value);
                    setCreateError(null);
                  }}
                  placeholder="Folder name"
                  className="flex-1 min-w-0 rounded-md px-2 py-1 text-[12px]"
                  style={{ border: '1px solid var(--c-hair)', background: 'var(--c-card)', color: 'var(--c-ink)' }}
                />
                <button
                  type="submit"
                  disabled={disabled || creating || newName.trim() === ''}
                  className="px-2.5 py-1 rounded-md text-[11.5px] font-medium disabled:opacity-50"
                  style={{ background: 'var(--c-accent)', color: '#fff' }}
                >
                  {creating ? 'Creating…' : 'Create folder'}
                </button>
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => {
                    setNewName(null);
                    setCreateError(null);
                  }}
                  className="px-2.5 py-1 rounded-md text-[11.5px] disabled:opacity-50"
                  style={{ color: 'var(--c-muted)' }}
                >
                  Cancel
                </button>
              </form>
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={() => setNewName('')}
                className="inline-flex items-center gap-1.5 text-[12px] disabled:opacity-50"
                style={{ color: 'var(--c-muted)' }}
              >
                <FolderPlus size={12} style={{ flexShrink: 0 }} />
                New folder
              </button>
            )}
            {formOpen && createError ? (
              <div
                role="alert"
                data-testid="new-folder-error"
                className="mt-1.5 rounded-md px-2.5 py-1.5 text-[12px]"
                style={{ background: 'rgba(220,38,38,0.08)', color: '#dc2626' }}
              >
                {createError}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {errors.map((message) => (
        <div
          key={message}
          role="alert"
          data-testid="directory-list-error"
          className="mt-1.5 rounded-md px-2.5 py-1.5 text-[12px]"
          style={{ background: 'rgba(220,38,38,0.08)', color: '#dc2626' }}
        >
          {message}
        </div>
      ))}
    </div>
  );
}

/** Normalize a host path for prefix comparison: `/`-sep, no trailing slash. */
export function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}
