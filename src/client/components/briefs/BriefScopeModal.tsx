import { useState } from 'react';

/**
 * 0.1.96 brief scope. All roots covers every page root of the chosen
 * specification (no `origin.roots`). A scoped brief carries an explicit list of
 * that specification's page root ids.
 */
export type BriefScope =
  | { kind: 'whole-release' }
  | { kind: 'roots'; roots: string[] };

/**
 * 2.1.121 (M21 `m21m17ax`) — one page root of the CHOSEN SPECIFICATION, as
 * `get_spec_project_scope` lists it. `changedPages` is present only once the
 * window (`from`/`to`) is chosen.
 */
export interface BriefScopeTarget {
  id: string;
  changedPages?: number;
}

interface FieldsProps {
  /** The page roots of the chosen specification, in its registry order. */
  targets: readonly BriefScopeTarget[];
  /** Entity changes of the window — root-agnostic, shown once. Absent = not known (yet). */
  changedEntities?: number;
  /** `true` while the counts of the window are being read. */
  countsLoading?: boolean;
  /** Reports the current scope up on every mode/selection change. */
  onChange: (scope: BriefScope) => void;
  /** Mode shown first — default `whole-release` (mode a). */
  initialMode?: 'whole-release' | 'roots';
}

/**
 * Brief-scope picker fields (M21 `m21m17ax`, L13). Two modes:
 *   - all roots (default): the brief covers every page root of the chosen
 *     specification — `origin.roots` is not sent;
 *   - selected roots: the author checks specific page roots of that
 *     specification; each shows its changed-page count for the window, and the
 *     entity changes — root-agnostic — show once, as one shared count.
 *
 * 2.1.121: the roots and the counts are no longer this project's roots probed
 * with `release_diff` — they are the attached specification's, read by the
 * window from `get_spec_project_scope` (M64) and handed in as props. Presentational
 * only (no dialog chrome / confirm button), embedded in the "Generate brief"
 * window (CreateBriefDialog). The chosen `BriefScope` flows through to
 * `origin.roots` — `kind: 'whole-release'` ⇒ omit, `kind: 'roots'` ⇒ the array.
 */
export function BriefScopeFields({
  targets,
  changedEntities,
  countsLoading = false,
  onChange,
  initialMode = 'whole-release',
}: FieldsProps) {
  const [mode, setMode] = useState<'whole-release' | 'roots'>(initialMode);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  // Report the scope up whenever mode/selection changes. Called directly from the
  // handlers (not an effect) so the parent never needs to memoize `onChange`.
  const emit = (nextMode: 'whole-release' | 'roots', nextSelected: Set<string>) => {
    if (nextMode === 'whole-release') onChange({ kind: 'whole-release' });
    else onChange({ kind: 'roots', roots: targets.filter((r) => nextSelected.has(r.id)).map((r) => r.id) });
  };

  const chooseMode = (next: 'whole-release' | 'roots') => {
    setMode(next);
    emit(next, selected);
  };

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
    emit(mode, next);
  };

  const count = (n: number | undefined) => (countsLoading ? '…' : n === undefined ? '—' : `${n} changed`);

  return (
    <div className="space-y-2">
      <label className="flex items-start gap-2 cursor-pointer">
        <input
          type="radio"
          name="brief-scope"
          checked={mode === 'whole-release'}
          onChange={() => chooseMode('whole-release')}
          className="mt-0.5"
        />
        <span>
          <span style={{ color: 'var(--c-ink)' }}>All roots</span>
          <span className="block text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
            Cover every page root of the specification.
          </span>
        </span>
      </label>

      <label className="flex items-start gap-2 cursor-pointer">
        <input
          type="radio"
          name="brief-scope"
          checked={mode === 'roots'}
          onChange={() => chooseMode('roots')}
          className="mt-0.5"
        />
        <span>
          <span style={{ color: 'var(--c-ink)' }}>Selected roots</span>
          <span className="block text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
            Scope the brief to specific roots.
          </span>
        </span>
      </label>

      {mode === 'roots' && (
        <div
          className="rounded-md p-2 space-y-1.5"
          style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
        >
          {targets.length === 0 && (
            <div className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
              The specification has no page roots.
            </div>
          )}
          {targets.map((root) => (
            <label
              key={root.id}
              className="flex items-center justify-between gap-2 cursor-pointer px-1 py-0.5"
            >
              <span className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={selected.has(root.id)}
                  onChange={() => toggle(root.id)}
                />
                <span style={{ color: 'var(--c-ink)' }}>{root.id}</span>
              </span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--c-muted)' }}>
                {count(root.changedPages)}
              </span>
            </label>
          ))}
          <div
            className="flex items-center justify-between gap-2 px-1 pt-1.5 text-[11px]"
            style={{ borderTop: '1px solid var(--c-hair)', color: 'var(--c-muted)' }}
            data-testid="brief-scope-entity-count"
          >
            <span>Entities (shared by every root)</span>
            <span className="font-mono">{count(changedEntities)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
