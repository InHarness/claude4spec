import { describe, it, expect } from 'vitest';
import { readBriefOrigin } from './origin.js';

describe('readBriefOrigin (M21 `evyvs198`, 2.1.121)', () => {
  it('no `origin` key is a brief from a conversation, not a malformed file', () => {
    expect(readBriefOrigin({ type: 'brief', generated_at: '2026-01-01T00:00:00.000Z' })).toEqual({ kind: 'none' });
  });

  it('reads a well-formed origin; `from: null` means from the beginning; empty roots are dropped', () => {
    expect(readBriefOrigin({ origin: { spec: 'shop-spec', from: 'v0.3', to: 'v0.4', roots: ['pages'] } })).toEqual({
      kind: 'origin',
      origin: { spec: 'shop-spec', from: 'v0.3', to: 'v0.4', roots: ['pages'] },
    });
    expect(readBriefOrigin({ origin: { spec: 'shop-spec', from: null, to: 'v0.1', roots: [] } })).toEqual({
      kind: 'origin',
      origin: { spec: 'shop-spec', from: null, to: 'v0.1' },
    });
  });

  it('[ac:ac-plik-z-type-brief-ale-bez-from-releas] an origin without `to` is malformed', () => {
    expect(readBriefOrigin({ origin: { spec: 'shop-spec', from: 'v0.3' } }).kind).toBe('malformed');
    expect(readBriefOrigin({ origin: { spec: 'shop-spec', from: 'v0.3', to: null } }).kind).toBe('malformed');
  });

  it('[ac:ac-frontmatter-briefu-nie-ma-wartosci-st] an origin missing `spec`, or with roots of the wrong type, is malformed', () => {
    expect(readBriefOrigin({ origin: { from: 'v0.3', to: 'v0.4' } }).kind).toBe('malformed');
    expect(readBriefOrigin({ origin: { spec: 's', from: 'v0.3', to: 'v0.4', roots: 'pages' } }).kind).toBe('malformed');
    expect(readBriefOrigin({ origin: 'v0.3..v0.4' }).kind).toBe('malformed');
  });
});
