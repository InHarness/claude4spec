import { describe, expect, it } from 'vitest';
import { isUserRootKind, KIND_DECLARATIONS, USER_ROOT_KINDS, type RootKind } from './root-kinds.js';

// 2.2.8 (M01 `m01rootsval` pts 5, 8): the user-root kinds are the kinds whose
// declaration has the source „konfiguracja” — derived, never kept beside them.
describe('USER_ROOT_KINDS (2.2.8)', () => {
  it('equals the kinds declared with source config, in declaration order', () => {
    const configKinds = (Object.keys(KIND_DECLARATIONS) as RootKind[]).filter(
      (k) => KIND_DECLARATIONS[k].source === 'config',
    );
    expect(USER_ROOT_KINDS).toEqual(configKinds);
    expect(USER_ROOT_KINDS).toEqual(['pages', 'sources']);
  });

  it('isUserRootKind admits exactly the config-source kinds', () => {
    for (const k of Object.keys(KIND_DECLARATIONS) as RootKind[]) {
      expect(isUserRootKind(k)).toBe(KIND_DECLARATIONS[k].source === 'config');
    }
  });
});
