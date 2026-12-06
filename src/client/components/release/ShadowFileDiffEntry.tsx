import { useState } from 'react';
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import type { ShadowDiffResponse, ShadowFileDiffHunk, ShadowFileDiffResponse } from '../../../shared/entities.js';
import { useShadowFileDiff } from '../../hooks/useReleases.js';
import { useShadowRepoRoot } from '../shadows/shadow-repo-context.js';

export const FILE_PREVIEW_LOADING_MESSAGE = 'Loading the file…';
export const FILE_PREVIEW_ERROR_PREFIX = 'The file preview failed:';
export const FILE_PREVIEW_BINARY_LABEL = 'binary file';

/**
 * 2.1.106 (M56 L5 mom65nly, `pxj5amp1`) — one entry of the shadow screen's
 * outside-projects banner (a path of `outsideProjectFiles`, 2.1.121; the screen
 * is `/workspace/shadows`). It expands into the preview of the file outside the
 * workspace projects from
 * `GET /api/shadow-file-diff`, loaded on the first expansion (the query is
 * enabled from then on; collapsing keeps the cache):
 *
 * - above the hunks, „in {project name}” when the preview returned a project,
 *   and the source path of a `renamed` file;
 * - then the hunks in the style of the Compare tab's line diff — the
 *   merge-base's lines removed, the shadow tip's lines added, the context lines
 *   around them;
 * - a binary file shows the label „binary file” instead;
 * - while loading, a spinner; after an error, the error message where the
 *   hunks would be.
 *
 * Before the expansion the entry is the path alone: `outsideProjectFiles` holds
 * paths only, so the list does not know a path's project. The query key
 * carries the SHAs of the CURRENT comparison answer (`diff`).
 */
export function ShadowFileDiffEntry({ diff, path }: { diff: ShadowDiffResponse; path: string }) {
  const [expanded, setExpanded] = useState(false);
  const [requested, setRequested] = useState(false);
  const repoRoot = useShadowRepoRoot();
  const { data, error, isLoading, isFetching, refetch } = useShadowFileDiff(repoRoot, diff, path, requested);

  function toggle() {
    // Expanding again after a failed load retries it (the query has `retry: false`).
    if (!expanded && error) void refetch();
    setExpanded((open) => !open);
    setRequested(true);
  }

  return (
    <li data-shadow-outside-file={path} data-expanded={expanded ? '' : undefined}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="flex items-center gap-1 text-left w-full"
        data-shadow-outside-file-toggle
      >
        {expanded ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        <span>{path}</span>
      </button>
      {expanded && (
        <div className="mt-1 mb-2 ml-4" data-shadow-file-preview>
          {/* A retry keeps the old `error` while it is in flight: the spinner wins until it answers. */}
          <FilePreviewBody data={data} error={isFetching ? null : error} loading={isLoading || isFetching} />
        </div>
      )}
    </li>
  );
}

/** The body of an expanded file preview — shared with the cards of the plan groups (2.1.110). */
export function FilePreviewBody({
  data,
  error,
  loading,
}: {
  data: ShadowFileDiffResponse | undefined;
  error: Error | null;
  loading: boolean;
}) {
  if (error) {
    return (
      <div
        className="rounded-md px-3 py-2 text-[12px]"
        style={{ background: 'rgba(220,38,38,0.08)', border: '1px solid rgba(220,38,38,0.3)', color: '#dc2626' }}
        role="alert"
        data-shadow-file-state="error"
      >
        {FILE_PREVIEW_ERROR_PREFIX} {error.message}
      </div>
    );
  }
  if (loading || !data) {
    return (
      <div
        className="flex items-center gap-2 text-[12px] py-2"
        style={{ color: 'var(--c-muted)' }}
        role="status"
        data-shadow-file-state="loading"
      >
        <Loader2 size={12} className="animate-spin" aria-hidden />
        {FILE_PREVIEW_LOADING_MESSAGE}
      </div>
    );
  }
  return (
    <div className="space-y-1" data-shadow-file-state="loaded">
      {(data.projectName || (data.status === 'renamed' && data.oldPath)) && (
        <div className="text-[11.5px]" style={{ color: 'var(--c-muted)', fontFamily: 'var(--font-body)' }}>
          {data.projectName && <span data-shadow-file-project>{`in ${data.projectName}`}</span>}
          {data.projectName && data.status === 'renamed' && data.oldPath && <span> · </span>}
          {data.status === 'renamed' && data.oldPath && <span data-shadow-file-old-path>{`renamed from ${data.oldPath}`}</span>}
        </div>
      )}
      {data.binary ? (
        <span
          className="inline-block rounded px-1.5 py-0.5 text-[11px]"
          style={{ background: 'rgba(217,119,6,0.10)', border: '1px solid rgba(217,119,6,0.35)', color: '#a87033' }}
          data-shadow-file-binary
        >
          {FILE_PREVIEW_BINARY_LABEL}
        </span>
      ) : (
        <div className="space-y-2" data-shadow-file-hunks>
          {data.hunks.map((hunk, i) => (
            <FileHunk key={i} hunk={hunk} />
          ))}
        </div>
      )}
    </div>
  );
}

/** The bridge's `code` typography tokens, as in `DiffView` (record `diff-view`). */
const CODE_TYPE = { fontFamily: 'var(--font-mono)', fontSize: 'var(--text-code)' } as const;

/** One hunk as a line diff: context, the merge-base's lines (removed), the tip's lines (added), context. */
function FileHunk({ hunk }: { hunk: ShadowFileDiffHunk }) {
  const header = [
    hunk.start.base !== null ? `base @ line ${hunk.start.base}` : null,
    hunk.start.theirs !== null ? `shadow @ line ${hunk.start.theirs}` : null,
  ]
    .filter((s): s is string => s !== null)
    .join(' → ');
  return (
    <div
      className="rounded overflow-hidden"
      style={{ ...CODE_TYPE, background: 'var(--c-panel)', border: '1px solid var(--c-hair)' }}
      data-shadow-file-hunk
    >
      <div
        className="px-2 py-0.5"
        style={{ color: 'var(--c-subtle)', borderBottom: '1px solid var(--c-hair)', fontFamily: 'var(--font-body)' }}
        data-hunk-header
      >
        {header}
      </div>
      {hunk.contextBefore.map((line, i) => (
        <Row key={`b${i}`} line={line} tone="ctx" />
      ))}
      {hunk.base.map((line, i) => (
        <Row key={`r${i}`} line={line} tone="base" />
      ))}
      {hunk.theirs.map((line, i) => (
        <Row key={`t${i}`} line={line} tone="theirs" />
      ))}
      {hunk.contextAfter.map((line, i) => (
        <Row key={`a${i}`} line={line} tone="ctx" />
      ))}
    </div>
  );
}

function Row({ line, tone }: { line: string; tone: 'base' | 'theirs' | 'ctx' }) {
  // The Compare tab's line-diff tokens: removed on `--c-red-soft`, added on `--c-green-soft`, context muted.
  const bg = tone === 'base' ? 'var(--c-red-soft)' : tone === 'theirs' ? 'var(--c-green-soft)' : 'transparent';
  const fg = tone === 'ctx' ? 'var(--c-muted)' : 'var(--c-ink)';
  const mark = tone === 'base' ? '-' : tone === 'theirs' ? '+' : ' ';
  return (
    <div
      className="whitespace-pre-wrap break-words"
      style={{ background: bg, color: fg, paddingLeft: 6, paddingRight: 8 }}
      data-hunk-line={tone === 'ctx' ? 'context' : tone}
    >
      <span aria-hidden style={{ userSelect: 'none', opacity: 0.6 }} data-hunk-mark>
        {mark}{' '}
      </span>
      <span data-hunk-text>{line}</span>
    </div>
  );
}
