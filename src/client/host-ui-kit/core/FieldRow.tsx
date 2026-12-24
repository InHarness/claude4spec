import type { ReactNode } from 'react';
import { withStability } from '../stability.js';

/**
 * `FieldRow` (Core, `stable`; contributed by M13) — a single key/value pair in
 * a detail view. The label sits in a fixed-width column, the value fills the
 * rest. Compose many inside a {@link FieldGrid}.
 *
 * 2.2.26 (Host API `2.4.0`, M33 `3wlhpmel`) — `layout: 'stacked'` puts the label
 * on its own line above the value instead: no label column, the value starts
 * at the left edge and takes the full width, `align` is ignored, and there is
 * no switching by width. A stacked row spans the full width of its
 * {@link FieldGrid}.
 *
 * Pure-presentational: label and value are props (value is arbitrary content).
 */
export interface FieldRowProps {
  label: ReactNode;
  children: ReactNode;
  /**
   * Defaults to `'center'`. `'start'` (for multi-line values): the row is
   * `align-items: flex-start` and the label gets a 2 px `padding-top`, so it
   * sits on the line of the value's first row. Ignored when `layout` is `'stacked'`.
   */
  align?: 'center' | 'start';
  /**
   * Defaults to `'inline'` (label in a 140 px column, value beside it).
   * `'stacked'`: the label on its own line above the value, the value from the
   * left edge at full width.
   */
  layout?: 'inline' | 'stacked';
}

const LABEL_CLASS = 'font-mono text-[11px] uppercase tracking-wider';
const VALUE_CLASS = 'min-w-0 text-[13.5px]';

function FieldRowImpl({ label, children, align = 'center', layout = 'inline' }: FieldRowProps) {
  if (layout === 'stacked') {
    return (
      <div
        className="flex flex-col gap-1"
        data-layout="stacked"
        style={{ width: '100%', gridColumn: '1 / -1', alignSelf: 'stretch' }}
      >
        <div className={LABEL_CLASS} style={{ color: 'var(--c-subtle)' }}>
          {label}
        </div>
        <div className={VALUE_CLASS} style={{ color: 'var(--c-ink)', width: '100%' }}>
          {children}
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-3" style={{ alignItems: align === 'start' ? 'flex-start' : 'center' }}>
      <div
        className={`${LABEL_CLASS} shrink-0`}
        style={{ color: 'var(--c-subtle)', width: 140, paddingTop: align === 'start' ? 2 : 0 }}
      >
        {label}
      </div>
      <div className={`flex-1 ${VALUE_CLASS}`} style={{ color: 'var(--c-ink)' }}>
        {children}
      </div>
    </div>
  );
}

export const FieldRow = withStability(FieldRowImpl, 'stable');
