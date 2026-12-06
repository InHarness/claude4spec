import { useState } from 'react';
import type { RawDeltaFileChange } from '../../../shared/entities.js';
import { colorForOp, labelForOp, type EntityOp } from '../../lib/release-diff/colors.js';
import { DiffView } from '../../host-ui-kit/detail/DiffView.js';
import { toDiffViewHunks } from '../../lib/release-diff/to-diff-view.js';

/** The delta's `files` op spelled in the screen's state vocabulary. */
function fileOp(op: RawDeltaFileChange['op']): EntityOp {
  if (op === 'create') return 'created';
  if (op === 'delete') return 'deleted';
  return 'modified';
}

function formatSize(size: number | null): string {
  return size === null ? '—' : `${size} B`;
}

/**
 * 2.1.121 (ui-view `release-detail`, section Files; M17 `87eua06x`) — one file
 * of a release root without a structural diff (the code root, for instance):
 * path, the label `added` / `modified` / `deleted` and an expandable (▸/▾)
 * line diff. A binary file shows the sizes of both sides instead.
 */
export function FileDiffCard({ change }: { change: RawDeltaFileChange }) {
  const [expanded, setExpanded] = useState(false);
  const op = fileOp(change.op);
  const color = colorForOp(op);
  const expandable = change.binary === undefined && change.line_diff !== undefined;
  return (
    <div
      className="rounded-md"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
      data-diff-card={`file:${change.rootId}/${change.path}`}
    >
      <button
        type="button"
        onClick={() => expandable && setExpanded((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left"
        style={{ cursor: expandable ? 'pointer' : 'default' }}
      >
        {expandable && (
          <span className="text-[11.5px] font-mono" style={{ color: 'var(--c-muted)' }}>
            {expanded ? '▾' : '▸'}
          </span>
        )}
        <span
          className="inline-block rounded text-[10px] font-mono px-1.5 py-0.5 uppercase"
          style={{ background: color.bg, color: color.fg }}
        >
          {labelForOp(op)}
        </span>
        <span className="text-[11.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
          file
        </span>
        <span className="text-[13px] font-mono" style={{ color: 'var(--c-ink)' }}>
          {change.path}
        </span>
        {change.binary && (
          <>
            <span className="flex-1" />
            <span className="text-[11.5px] font-mono" style={{ color: 'var(--c-subtle)' }} data-testid="file-binary-sizes">
              binary · {formatSize(change.binary.fromSize)} → {formatSize(change.binary.toSize)}
            </span>
          </>
        )}
      </button>
      {expandable && expanded && (
        <div className="px-3 pb-3">
          <DiffView hunks={toDiffViewHunks(change.line_diff!)} />
        </div>
      )}
    </div>
  );
}
