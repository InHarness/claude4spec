// @vitest-environment happy-dom
/**
 * M65 — the gate of the `Implement` action (`code-write`). 2.1.115: the root
 * kind `implementations`, its query keys and its `file:changed` event map are
 * gone; no root of that kind is registered, with or without `code-write`.
 */
import { describe, expect, it } from 'vitest';
import { hasCodeWriteCapability } from './implementations-api.js';
import { codeRootsFor } from '../../shared/root-kinds.js';

describe('M65 client state', () => {
  it('[section:4e4yjrq8] the Implement action needs code-write — an absent capability list is not taken as present', () => {
    expect(hasCodeWriteCapability(['code-root', 'code-write'])).toBe(true);
    expect(hasCodeWriteCapability(['code-root'])).toBe(false);
    expect(hasCodeWriteCapability(undefined)).toBe(false);
  });

  it('code-write brings no root: the code roots of a code-write project hold no `implementations` kind', () => {
    const kinds = codeRootsFor(new Set(['code-root', 'code-write'])).map((r) => r.kind as string);
    expect(kinds).not.toContain('implementations');
  });
});
