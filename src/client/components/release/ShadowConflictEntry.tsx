import { useState } from 'react';
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import type { ShadowConflictHunk, ShadowConflictResponse, ShadowDiffResponse } from '../../../shared/entities.js';
import type { GitConflictKind } from '../../../shared/git.js';
import { useShadowConflict } from '../../hooks/useReleases.js';
import { useShadowRepoRoot } from '../shadows/shadow-repo-context.js';

/**
 * 2.1.98 (M56 L5 mom65nly) — the label of a conflict that carries no hunks
 * (anything but a content conflict).
 */
export const CONFLICT_KIND_LABELS: Record<Exclude<GitConflictKind, 'content'>, string> = {
  'modify-delete': 'modify/delete',
  rename: 'rename',
  binary: 'binary file',
  other: 'other',
};

export const CONFLICT_PREVIEW_LOADING_MESSAGE = 'Loading the conflict…';
export const CONFLICT_PREVIEW_ERROR_PREFIX = 'The conflict preview failed:';

/**
 * 2.1.98 (M56 L5 mom65nly, `m3ygqn8g`) — one entry of the Shadows tab's
 * conflict list (`shadow-only` mode). It expands into the conflict preview
 * of `GET /api/shadow-conflict`, loaded on the first expansion (the query is
 * enabled from then on; collapsing keeps the cache):
 *
 * - the hunks as three sides master / base / shadow, in the style of the
 *   Compare tab's line diff, each side with the number of its first line and
 *   the context lines;
 * - an entry without hunks shows the label of its kind;
 * - the header of an entity file shows `<type>/<slug>`;
 * - while loading, a spinner; after an error, the error message where the
 *   hunks would be.
 *
 * The query key carries the SHAs of the CURRENT comparison answer (`diff`):
 * when master moves, `git:status-changed` refreshes the list, the new SHAs give
 * the entry a new key, and a path that left the conflicts leaves the list.
 */
export function ShadowConflictEntry({ diff, path }: { diff: ShadowDiffResponse; path: string }) {
  const [expanded, setExpanded] = useState(false);
  const [requested, setRequested] = useState(false);
  const repoRoot = useShadowRepoRoot();
  const { data, error, isLoading, refetch } = useShadowConflict(repoRoot, diff, path, requested);
  // ASSUMPTION:dev-9801 — only the preview carries `entity`, so the `<type>/<slug>` label joins the header once it has loaded.
  const entity = data?.entity;

  function toggle() {
    // Expanding again after a failed load retries it (the query has `retry: false`
    // and stays mounted while collapsed, so nothing else would refetch it).
    if (!expanded && error) void refetch();
    setExpanded((open) => !open);
    setRequested(true);
  }

  return (
    <li data-shadow-conflict={path} data-expanded={expanded ? '' : undefined}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="flex items-center gap-1 text-left w-full"
        style={{ color: 'var(--c-muted)' }}
        data-shadow-conflict-toggle
      >
        {expanded ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        <span>{path}</span>
        {entity && (
          <span
            className="ml-2 rounded px-1.5 text-[11px]"
            style={{ background: 'var(--c-panel)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
            data-shadow-conflict-entity
          >
            {`${entity.type}/${entity.slug}`}
          </span>
        )}
      </button>
      {expanded && (
        <div className="mt-1 mb-2 ml-4" data-shadow-conflict-preview>
          <ConflictPreviewBody data={data} error={error} loading={isLoading} />
        </div>
      )}
    </li>
  );
}

function ConflictPreviewBody({
  data,
  error,
  loading,
}: {
  data: ShadowConflictResponse | undefined;
  error: Error | null;
  loading: boolean;
}) {
  if (error) {
    return (
      <div
        className="rounded-md px-3 py-2 text-[12px]"
        style={{ background: 'rgba(220,38,38,0.08)', border: '1px solid rgba(220,38,38,0.3)', color: '#dc2626' }}
        role="alert"
        data-shadow-conflict-state="error"
      >
        {CONFLICT_PREVIEW_ERROR_PREFIX} {error.message}
      </div>
    );
  }
  if (loading || !data) {
    return (
      <div
        className="flex items-center gap-2 text-[12px] py-2"
        style={{ color: 'var(--c-muted)' }}
        role="status"
        data-shadow-conflict-state="loading"
      >
        <Loader2 size={12} className="animate-spin" aria-hidden />
        {CONFLICT_PREVIEW_LOADING_MESSAGE}
      </div>
    );
  }
  if (data.hunks.length === 0) {
    const label = data.kind === 'content' ? null : CONFLICT_KIND_LABELS[data.kind];
    return label ? (
      <span
        className="inline-block rounded px-1.5 py-0.5 text-[11px]"
        style={{ background: 'rgba(217,119,6,0.10)', border: '1px solid rgba(217,119,6,0.35)', color: '#a87033' }}
        data-shadow-conflict-kind={data.kind}
      >
        {label}
      </span>
    ) : null;
  }
  return (
    <div className="space-y-2" data-shadow-conflict-hunks>
      {data.hunks.map((hunk, i) => (
        <ConflictHunk key={i} hunk={hunk} />
      ))}
    </div>
  );
}

type Side = 'ours' | 'base' | 'theirs';

const SIDES: Array<{ side: Side; title: string }> = [
  { side: 'ours', title: 'master' },
  { side: 'base', title: 'base' },
  { side: 'theirs', title: 'shadow' },
];

/** One hunk: three columns, each its context before, its own lines and its context after. */
function ConflictHunk({ hunk }: { hunk: ShadowConflictHunk }) {
  return (
    <div
      className="grid grid-cols-3 gap-px rounded overflow-hidden"
      style={{ ...CODE_TYPE, background: 'var(--c-hair)' }}
      data-shadow-conflict-hunk
    >
      {SIDES.map(({ side, title }) => {
        const start = hunk.start[side];
        return (
          <div key={side} style={{ background: 'var(--c-panel)' }} data-hunk-side={side}>
            <div
              className="px-2 py-0.5"
              style={{ color: 'var(--c-subtle)', borderBottom: '1px solid var(--c-hair)', fontFamily: 'var(--font-body)' }}
              data-hunk-side-header
            >
              {title}
              {start !== null && <span data-hunk-start>{` @ line ${start}`}</span>}
            </div>
            {hunk.contextBefore.map((line, i) => (
              <Row key={`b${i}`} line={line} tone="ctx" />
            ))}
            {hunk[side].map((line, i) => (
              <Row key={`h${i}`} line={line} tone={side} />
            ))}
            {hunk.contextAfter.map((line, i) => (
              <Row key={`a${i}`} line={line} tone="ctx" />
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** The bridge's `code` typography tokens, as in `DiffView` (record `diff-view`). */
const CODE_TYPE = { fontFamily: 'var(--font-mono)', fontSize: 'var(--text-code)' } as const;

function Row({ line, tone }: { line: string; tone: Side | 'ctx' }) {
  // The Compare tab's line-diff tokens: master on `--c-red-soft`, shadow on `--c-green-soft`, context muted.
  const bg = tone === 'ours' ? 'var(--c-red-soft)' : tone === 'theirs' ? 'var(--c-green-soft)' : 'transparent';
  const fg = tone === 'ctx' ? 'var(--c-muted)' : 'var(--c-ink)';
  return (
    <div
      className="whitespace-pre-wrap break-words"
      style={{ background: bg, color: fg, paddingLeft: 6, paddingRight: 8 }}
      data-hunk-line={tone === 'ctx' ? 'context' : 'hunk'}
    >
      {line || ' '}
    </div>
  );
}
