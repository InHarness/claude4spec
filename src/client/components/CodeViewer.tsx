import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import hljs from 'highlight.js/lib/common';
import { FileCode2 } from 'lucide-react';
import type { CodeFileResponse } from '../../shared/code-files.js';
import { API_BASE, ApiError, apiFetch, handle } from '../lib/api-core.js';

/** Texts of the view's alternative states (ui-view `code-viewer`). */
export const CODE_BINARY_MESSAGE = 'This file is binary and cannot be previewed.';
export const CODE_NOT_FOUND_MESSAGE = 'This file does not exist in the code root.';
export const CODE_EXCLUDED_MESSAGE = 'This path is excluded from the code root.';
export const CODE_LOAD_MORE_LABEL = 'Load further lines';

/**
 * 2.1.89 (M62 `ppy5esvs` „Zapytania”) — the query key of one file window:
 * `['code-file', rootId, path, …]`. `file:changed` invalidates the prefix
 * `['code-file', rootId]` (see `useFileWatcher`).
 */
export function codeFileKey(rootId: string, path: string, startLine: number): readonly unknown[] {
  return ['code-file', rootId, path, startLine];
}

/** `GET /api/code/files` (endpoint `get-api-code-files`) — the file window, DTO `code-file-response`. */
export async function fetchCodeFile(rootId: string, path: string, startLine?: number): Promise<CodeFileResponse> {
  const q = new URLSearchParams({ rootId, path });
  if (startLine !== undefined && startLine > 1) q.set('startLine', String(startLine));
  return handle<CodeFileResponse>(await apiFetch(`${API_BASE}/code/files?${q.toString()}`));
}

type ViewState = 'loading' | 'binary' | 'too-large' | 'not-found' | 'excluded' | 'error' | 'ready';

function stateOf(data: CodeFileResponse | undefined, error: unknown, isLoading: boolean): ViewState {
  if (isLoading) return 'loading';
  if (error) {
    const code = error instanceof ApiError ? error.code : '';
    if (code === 'CODE_FILE_BINARY') return 'binary';
    if (code === 'CODE_PATH_NOT_FOUND') return 'not-found';
    if (code === 'CODE_PATH_EXCLUDED') return 'excluded';
    return 'error';
  }
  if (data?.truncated) return 'too-large';
  return 'ready';
}

/** Highlighted HTML of the window's text (highlight.js escapes the source). */
function highlighted(content: string, language: string | null | undefined): string {
  try {
    if (language && hljs.getLanguage(language)) return hljs.highlight(content, { language, ignoreIllegals: true }).value;
  } catch {
    // fall through to plain, escaped text
  }
  return content.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * ui-view `code-viewer` (M62 `uyjyjg68`) — the read-only preview of one text
 * file of the code root, opened on the page route by the render branch
 * `fileType === 'code'` (M50 `l5editor`). Line numbers and syntax
 * highlighting; no control that writes — no editor, no save, no rename, no
 * delete. The window comes from `GET /api/code/files`.
 *
 * States: `loading`, `binary` (no content), `too-large` (the window plus the
 * action that loads further lines), `not-found` (e.g. gone after a branch
 * switch), `excluded`. A branch switch outside C4S reaches the open view as
 * `file:changed` → the `['code-file', rootId]` invalidation, so the view
 * refetches the file of the target branch without a page reload.
 */
export function CodeViewer({ rootId, path }: { rootId: string; path: string }) {
  // Keyed by the caller on `${rootId}/${path}`: a new file starts at line 1.
  const [startLine, setStartLine] = useState(1);
  const { data, error, isLoading } = useQuery({
    queryKey: codeFileKey(rootId, path, startLine),
    queryFn: () => fetchCodeFile(rootId, path, startLine),
    retry: false,
  });
  // A further window that fails (the file got shorter — a branch switched
  // outside C4S — and `startLine` is now past its end) falls back to the start
  // of the file instead of showing the refusal.
  useEffect(() => {
    if (error && startLine !== 1) setStartLine(1);
  }, [error, startLine]);
  const state = stateOf(data, error, isLoading);
  const html = useMemo(() => (data ? highlighted(data.content, data.language) : ''), [data]);
  const lineNumbers = useMemo(() => {
    if (!data || data.endLine < data.startLine) return [];
    return Array.from({ length: data.endLine - data.startLine + 1 }, (_, i) => data.startLine + i);
  }, [data]);

  return (
    <div className="flex-1 flex flex-col min-h-0" data-testid="code-viewer" data-state={state}>
      <div
        className="flex items-center gap-2 px-4 py-2 text-[12px] font-mono"
        style={{ borderBottom: '1px solid var(--c-hair)', color: 'var(--c-muted)' }}
      >
        <FileCode2 size={13} style={{ color: 'var(--c-accent)' }} />
        <span className="truncate flex-1" style={{ color: 'var(--c-ink)' }}>
          {path}
        </span>
        <span data-code-readonly>Read-only</span>
      </div>
      {state === 'loading' && (
        <div className="px-4 py-3 text-[12px] italic" style={{ color: 'var(--c-subtle)' }}>
          Loading…
        </div>
      )}
      {state === 'binary' && <Message text={CODE_BINARY_MESSAGE} />}
      {state === 'not-found' && <Message text={CODE_NOT_FOUND_MESSAGE} />}
      {state === 'excluded' && <Message text={CODE_EXCLUDED_MESSAGE} />}
      {state === 'error' && <Message text={error instanceof Error ? error.message : 'The file could not be read.'} />}
      {(state === 'ready' || state === 'too-large') && data && (
        <div className="flex-1 min-h-0 overflow-auto nice-scroll">
          <div className="flex font-mono text-[12px]" style={{ lineHeight: '18px' }}>
            <pre
              aria-hidden
              data-line-numbers
              className="select-none text-right px-3 py-2 m-0"
              style={{ color: 'var(--c-subtle)', borderRight: '1px solid var(--c-hair)' }}
            >
              {lineNumbers.join('\n')}
            </pre>
            <pre className="flex-1 px-3 py-2 m-0 min-w-0">
              <code
                data-code-content
                className={data.language ? `hljs language-${data.language}` : 'hljs'}
                style={{ background: 'transparent' }}
                dangerouslySetInnerHTML={{ __html: html }}
              />
            </pre>
          </div>
          {state === 'too-large' && (
            <div className="flex items-center gap-3 px-4 py-2 text-[12px]" style={{ color: 'var(--c-muted)' }}>
              <span>
                Lines {data.startLine}–{data.endLine} of {data.totalLines}
              </span>
              {data.endLine < data.totalLines && (
                <button
                  type="button"
                  className="rounded px-2 py-0.5"
                  style={{ border: '1px solid var(--c-hair-strong)', color: 'var(--c-ink)' }}
                  // ASSUMPTION:dev-0904 — the next window replaces the shown one.
                  onClick={() => setStartLine(data.endLine + 1)}
                >
                  {CODE_LOAD_MORE_LABEL}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Message({ text }: { text: string }) {
  return (
    <div className="flex-1 flex items-center justify-center px-10 text-[13px]" style={{ color: 'var(--c-muted)' }}>
      {text}
    </div>
  );
}
