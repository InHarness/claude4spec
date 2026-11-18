/**
 * 2.1.77 (M18 `rxlzqki1`) — the "Tags" item of OTHERS inherits M18's
 * requirement `entities`: a project without the capability has no Tags item;
 * the other items stay in their order.
 */
import { describe, expect, it } from 'vitest';
import { othersItemsFor } from './Sidebar.js';

const labels = (caps: readonly string[] | undefined) => othersItemsFor(caps).map((i) => i.label);

describe('OTHERS items by capability (2.1.77)', () => {
  it('without `entities` there is no "Tags" item', () => {
    expect(labels(['pages', 'briefs'])).toEqual(['Plans', 'Releases', 'TODOs', 'Links', 'Briefs']);
  });

  it('with `entities` (or no capability list read yet) "Tags" stays in its place', () => {
    expect(labels(['pages', 'entities', 'briefs'])).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links', 'Briefs']);
    expect(labels(undefined)).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links', 'Briefs', 'Spec briefs']);
  });

  it('M21 `dcagtfpe`: without `briefs` there is no "Briefs" item (a Skill has neither Tags nor Briefs)', () => {
    expect(labels(['pages', 'entities'])).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links']);
    expect(labels(['pages', 'skill-exposure'])).toEqual(['Plans', 'Releases', 'TODOs', 'Links']);
  });

  it('[goal:pages-capability] without `pages` OTHERS has no Plans, Releases, TODOs or Links (M10, M17, M08, M14)', () => {
    expect(labels([])).toEqual([]);
    expect(labels(['pages'])).toEqual(['Plans', 'Releases', 'TODOs', 'Links']);
  });

  it('2.1.93 (M50 `0p15a2js`): "Spec briefs" needs `code-root` — last, after Briefs on the sixth place; without it the others keep their order', () => {
    const all = ['pages', 'entities', 'briefs', 'code-root'];
    expect(labels(all)).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links', 'Briefs', 'Spec briefs']);
    expect(othersItemsFor(all).find((i) => i.label === 'Spec briefs')?.to).toBe('/spec-briefs');
    expect(labels(['pages', 'entities', 'briefs'])).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links', 'Briefs']);
    expect(othersItemsFor(['pages', 'entities', 'briefs']).map((i) => i.to)).not.toContain('/spec-briefs');
    expect(labels(['code-root'])).toEqual(['Spec briefs']);
  });
});
