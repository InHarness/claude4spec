import { describe, it, expect } from 'vitest';
import { briefFileBase } from './file-name.js';

const AT = '2026-12-06T16:30:18.904Z';

describe('briefFileBase (M21 `n0xasyus`, 2.1.121)', () => {
  it('a brief with origin is `{from}-to-{to}`', () => {
    expect(briefFileBase({ from: 'v0.3', to: 'v0.4' }, AT)).toBe('v0-3-to-v0-4');
  });

  it('origin.from: null names `initial-to-{to}` (the `n0xasyus` example `initial-to-0-0-1.md`)', () => {
    expect(briefFileBase({ from: null, to: '0.0.1' }, AT)).toBe('initial-to-0-0-1');
  });

  it('[ac:ac-createbrief-roots-tworzy-dokladnie-je] mode (b) adds the roots segment; mode (a) omits it', () => {
    expect(briefFileBase({ from: 'v0.3', to: 'v0.4', roots: ['frontend', 'api'] }, AT)).toBe('v0-3-to-v0-4-frontend-api');
    expect(briefFileBase({ from: 'v0.3', to: 'v0.4', roots: [] }, AT)).toBe('v0-3-to-v0-4');
    expect(briefFileBase({ from: 'v0.3', to: 'v0.4' }, AT)).not.toBe(
      briefFileBase({ from: 'v0.3', to: 'v0.4', roots: ['pages'] }, AT),
    );
  });

  it('a brief without origin is `brief-{date of generated_at}`', () => {
    expect(briefFileBase(null, AT)).toBe('brief-2026-12-06');
    expect(briefFileBase(undefined, AT)).toBe('brief-2026-12-06');
  });

  it('the suffix closes the slug in both shapes', () => {
    expect(briefFileBase({ from: 'v0.3', to: 'v0.4', roots: ['pages'] }, AT, 'Drift Fix')).toBe('v0-3-to-v0-4-pages-drift-fix');
    expect(briefFileBase(null, AT, 'tail')).toBe('brief-2026-12-06-tail');
  });

  it('no name carries the current state of the specification', () => {
    for (const base of [briefFileBase({ from: 'v1', to: 'v2' }, AT), briefFileBase(null, AT)]) {
      expect(base).not.toMatch(/to-next|unreleased|current/);
    }
  });
});
