import { useEffect, useState } from 'react';
import { Dialog } from '../host-ui-kit/overlay/Dialog.js';
import { DirectoryList, normPath } from './DirectoryList.js';

/**
 * HOST-INTERNAL COMPONENT (2.1.20, Host UI Kit slice of M31 `j6b1z37u`, owner
 * M31): one implementation, unpublished to plugins, duplicating no catalog
 * anatomy — the window shell is the catalog's `Dialog`, its body the
 * host-internal `DirectoryList`. Its one host consumer is the
 * `directory-browse` window (M26 `m26ui01`) of the settings dir fields. It is
 * not a catalog entry, so it lives outside `host-ui-kit/`.
 *
 * 2.1.134: it takes a start directory and a boundary and passes both to
 * `DirectoryList`; the boundary is enforced by the server (going up stops
 * where the listing answers `parent: null`, `New folder` creates inside it).
 * On confirm it hands back the chosen absolute, canonical path together with
 * the boundary the server reported for it, so the consumer can relate the
 * two in the same canonical form.
 */

/**
 * Convert a chosen absolute path to a path relative to `base`, or `null` if it
 * is not inside `base`. `chosen === base` → `.` (the base itself).
 */
export function toProjectRelative(base: string, chosen: string): string | null {
  const b = normPath(base);
  const target = normPath(chosen);
  if (target === b) return '.';
  if (target.startsWith(b + '/')) return target.slice(b.length + 1);
  return null;
}

export interface DirectoryPickerModalProps {
  open: boolean;
  onClose: () => void;
  /** The directory the list starts in; absent = the boundary, else the server's start. */
  startPath?: string;
  /** The boundary of the list (absolute); absent = the workspace boundary. */
  boundary?: string;
  /**
   * Called on confirm with the chosen canonical absolute path and the boundary
   * the server reported for its listing (`null` when none). Return an error
   * message to keep the window open with it, or nothing to close it.
   */
  onSelect: (absPath: string, boundary: string | null) => string | null | void;
  title?: string;
}

/**
 * Modal directory picker built on the `Dialog` shell. The selection is the
 * currently-browsed folder (navigate into it, then confirm).
 */
export function DirectoryPickerModal({
  open,
  onClose,
  startPath,
  boundary,
  onSelect,
  title = 'Choose a directory',
}: DirectoryPickerModalProps) {
  const [cwd, setCwd] = useState('');
  const [listedBoundary, setListedBoundary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Reset transient state each time the modal opens.
  useEffect(() => {
    if (!open) return;
    setError(null);
  }, [open]);

  function confirm() {
    const chosen = cwd.trim();
    if (!chosen) return;
    const refusal = onSelect(chosen, listedBoundary);
    if (refusal) {
      setError(refusal);
      return;
    }
    onClose();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 rounded-md text-[11.5px]"
            style={{ color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={!cwd.trim()}
            className="px-2.5 py-1 rounded-md text-[11.5px] font-medium disabled:opacity-50"
            style={{ background: 'var(--c-accent)', color: '#fff' }}
          >
            Use this folder
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <DirectoryList
          onCwdChange={(p, listing) => {
            setCwd(p);
            setListedBoundary(listing.boundary);
            setError(null);
          }}
          initialPath={startPath ?? boundary}
          boundary={boundary}
        />
        {error ? (
          <div
            role="alert"
            className="rounded-md px-2.5 py-1.5 text-[12px]"
            style={{ background: 'rgba(220,38,38,0.08)', color: '#dc2626' }}
          >
            {error}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
