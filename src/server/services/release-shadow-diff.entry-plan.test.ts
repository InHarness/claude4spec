/**
 * 2.1.113 (M56 `88o6tt2w`, `n8q4uesw` (6)) — the rule of the entry plan's
 * exemption, `entryPlanChange`: the body (injected anchors included) and
 * `title` may change; `applied` keeps its value or goes to `true`; any other
 * header key, `applied: false` and a missing side (addition, deletion, move)
 * are refused.
 */
import { describe, expect, it } from 'vitest';
import { entryPlanChange } from './release-shadow-diff.js';

const plan = (header: string, body = '# P\n\nThe entry plan.\n'): string => `---\n${header}\n---\n${body}`;

describe('entryPlanChange (M56 88o6tt2w)', () => {
  it('[ac:ac-cien-zmieniajacy-cialo-planu-wejscia-2] a body change with `applied` kept is admitted, without the flag', () => {
    expect(entryPlanChange(plan('title: P\napplied: false'), plan('title: P\napplied: false', '# P\n\nRewritten.\n'))).toEqual({
      appliedToTrue: false,
    });
    expect(entryPlanChange(plan('title: P'), plan('title: P', '# P\n\nRewritten.\n'))).toEqual({ appliedToTrue: false });
  });

  it('[ac:ac-cien-zmieniajacy-title-planu-wejscia] a `title` change is admitted', () => {
    expect(entryPlanChange(plan('title: P\napplied: false'), plan('title: Renamed\napplied: false'))).toEqual({
      appliedToTrue: false,
    });
  });

  it('[ac:ac-cien-ustawiajacy-applied-true-i-wstrz] `applied` to `true` with an injected anchor is admitted, with the flag', () => {
    const after = plan('applied: true\ntitle: "P"', '<!-- anchor: abcd1234 -->\n# P\n\nThe entry plan.\n');
    expect(entryPlanChange(plan('title: P\napplied: false'), after)).toEqual({ appliedToTrue: true });
    expect(entryPlanChange(plan('title: P'), after)).toEqual({ appliedToTrue: true });
  });

  it('`applied` kept at `true` is admitted without the flag', () => {
    expect(entryPlanChange(plan('title: P\napplied: true'), plan('title: P\napplied: true', '# P\n\nMore.\n'))).toEqual({
      appliedToTrue: false,
    });
  });

  it('`applied: false` (from `true` or from no key), another header key and a missing side are refused', () => {
    expect(entryPlanChange(plan('title: P\napplied: true'), plan('title: P\napplied: false'))).toBeNull();
    expect(entryPlanChange(plan('title: P'), plan('title: P\napplied: false'))).toBeNull();
    expect(entryPlanChange(plan('title: P\napplied: false'), plan('title: P\napplied: false\nowner: x'))).toBeNull();
    expect(entryPlanChange(plan('title: P\ntype: plan'), plan('title: P\ntype: other'))).toBeNull();
    expect(entryPlanChange(null, plan('title: P'))).toBeNull();
    expect(entryPlanChange(plan('title: P'), null)).toBeNull();
  });
});
