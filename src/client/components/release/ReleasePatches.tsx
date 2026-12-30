import { Link } from '@tanstack/react-router';
import { FileWarning } from 'lucide-react';
import { encodePatchPath, type PatchListItemView } from '../../lib/patches-api.js';
import { PatchStateBadge } from '../AppliedBadge.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { PatchWorkflowRunBadges } from '../workflow-runs/PatchWorkflowRunActions.js';

/**
 * 2.1.121 (M23 `m23ui01`, `m23rel01`) — the patches' contribution to
 * `/releases`, tab List. A patch is pinned to a release by NAME (its
 * `release` field). The screen joins patches to the cards here, client-side,
 * so the release backend does not depend on patches.
 *
 *   - `known` — patches whose `release` names a release of the list, keyed by that name;
 *   - `unknown` — patches with no `release` (a legacy patch with `brief`
 *     included) or naming a release the project does not have (deleted,
 *     renamed). No fallback by file-name prefix.
 */
export function groupPatchesByRelease(
  patches: readonly PatchListItemView[],
  releaseNames: readonly string[],
): { known: Map<string, PatchListItemView[]>; unknown: PatchListItemView[] } {
  const names = new Set(releaseNames);
  const known = new Map<string, PatchListItemView[]>();
  const unknown: PatchListItemView[] = [];
  for (const p of patches) {
    if (p.releaseRef !== undefined && names.has(p.releaseRef)) {
      const arr = known.get(p.releaseRef) ?? [];
      arr.push(p);
      known.set(p.releaseRef, arr);
    } else {
      unknown.push(p);
    }
  }
  return { known, unknown };
}

/** The "Patches" block of a release card — shown only when the release has at least one patch. */
export function ReleasePatchesBlock({ patches }: { patches: readonly PatchListItemView[] }) {
  if (patches.length === 0) return null;
  return (
    <div className="mt-2 pt-2" style={{ borderTop: '1px solid var(--c-hair)' }} data-testid="release-patches">
      <div
        className="flex items-center gap-1.5 mb-1 text-[11px] font-semibold uppercase tracking-wide"
        style={{ color: 'var(--c-subtle)' }}
      >
        <FileWarning size={12} />
        Patches
        <span className="font-mono font-normal">({patches.length})</span>
      </div>
      <div className="space-y-1">
        {patches.map((p) => (
          <ReleasePatchRow key={p.path} patch={p} />
        ))}
      </div>
    </div>
  );
}

/** The "Release unknown" group at the bottom of the list — patches without a known release. */
export function ReleaseUnknownPatches({ patches }: { patches: readonly PatchListItemView[] }) {
  if (patches.length === 0) return null;
  return (
    <div className="mt-8" data-testid="release-unknown-patches">
      <div
        className="flex items-center gap-2 mb-2 text-[12px] font-semibold uppercase tracking-wide"
        style={{ color: 'var(--c-subtle)' }}
      >
        <FileWarning size={13} />
        Release unknown
        <span className="font-mono font-normal">({patches.length})</span>
      </div>
      <div
        className="mb-2 px-3 py-2 rounded-md text-[12px]"
        style={{ background: 'var(--c-panel)', border: '1px solid var(--c-hair)', color: 'var(--c-muted)' }}
        data-testid="release-unknown-banner"
      >
        No matching release
      </div>
      <div className="space-y-1">
        {patches.map((p) => (
          <ReleasePatchRow key={p.path} patch={p} />
        ))}
      </div>
    </div>
  );
}

/**
 * One patch row: Title, the `patch_kind` badge, the state badge (`pending ⏳`
 * / `applied ✅` / `rejected ✖`, from the resolved `state`) and "Open" → the
 * patch page.
 *
 * 2.1.199 (ui-view `releases-list`, M66 `k4f5501k`): the row keeps the place
 * for the workflow engine's fragment — the badge of the patch's last run
 * (local or Remote Run, M66 `nw105qb4`) and `Cancel` beside a Remote Run in a
 * state that is not final, the same component as on the patch page. The row
 * renders at once; the fragment appears when the run list answers, and is
 * gone without the capability `pages`.
 *
 * 2.2.47 (M23 `m23ui01`, ACs `ac-karta-release-u-na-releases-pokazuje-2/-3`):
 * a `rejected` patch gets a second line with its reason, cut to one line
 * (line breaks folded, overflow ellipsed), the full text in the tooltip. The
 * same row serves the „Patches” block and the „Release unknown” group.
 */
function ReleasePatchRow({ patch }: { patch: PatchListItemView }) {
  const reason = patch.state === 'rejected' ? (patch.rejectedReason ?? '').trim() : '';
  return (
    <div
      className="px-3 py-1.5 rounded-md"
      style={{ background: 'var(--c-panel)', border: '1px solid var(--c-hair)' }}
      data-patch-row={patch.path}
    >
      <div className="flex items-center gap-2">
        <span className="flex-1 min-w-0 text-[12px] font-medium truncate" style={{ color: 'var(--c-ink)' }} title={patch.path}>
          {patch.title}
        </span>
        <Badge label={patch.patchKind} mono small foreground="var(--c-muted)" />
        <PatchStateBadge state={patch.state} small />
        <PatchWorkflowRunBadges patchPath={patch.path} />
        <Link
          to="/patches/$path"
          params={{ path: encodePatchPath(patch.path) }}
          className="text-[11.5px] shrink-0"
          style={{ color: 'var(--c-accent)' }}
        >
          Open
        </Link>
      </div>
      {reason !== '' && (
        <div
          className="mt-0.5 text-[11.5px] truncate whitespace-nowrap"
          style={{ color: 'var(--c-muted)' }}
          title={reason}
          data-patch-rejected-reason
        >
          {oneLine(reason)}
        </div>
      )}
    </div>
  );
}

/** The reason folded to one line: every run of whitespace, line breaks included, becomes one space. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ');
}
