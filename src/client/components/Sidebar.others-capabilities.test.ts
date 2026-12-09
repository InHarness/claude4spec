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
    expect(labels(undefined)).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links', 'Briefs']);
  });

  it('M21 `dcagtfpe`: without `briefs` there is no "Briefs" item (a Skill has neither Tags nor Briefs)', () => {
    expect(labels(['pages', 'entities'])).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links']);
    expect(labels(['pages', 'skill-exposure'])).toEqual(['Plans', 'Releases', 'TODOs', 'Links']);
  });

  it('[goal:pages-capability] without `pages` OTHERS has no Plans, TODOs or Links (M10, M08, M14); Releases (M17) stays', () => {
    expect(labels([])).toEqual(['Releases']);
    expect(labels(['pages'])).toEqual(['Plans', 'Releases', 'TODOs', 'Links']);
  });

  it('[ac:ac-w-projekcie-typu-workflow-sekcja-othe] 2.1.129: in a Workflow project (capability `workflow` only) OTHERS has no "Plans" item', () => {
    expect(labels(['workflow'])).not.toContain('Plans');
    expect(labels(['workflow'])).toEqual(['Releases']);
  });

  it('[ac:ac-wpis-releases-w-others-submenu-sidebar] 2.1.121: "Releases" is in OTHERS in every project type — it requires no capability', () => {
    for (const caps of [[], ['code-root'], ['pages'], ['pages', 'skill-exposure'], ['pages', 'entities', 'briefs']]) {
      expect(othersItemsFor(caps).find((i) => i.label === 'Releases')?.to).toBe('/releases');
    }
  });

  it('2.1.121 (M64): no "Spec briefs" item — the view `spec-briefs-list` is gone; `code-root` alone gives only Releases', () => {
    const all = ['pages', 'entities', 'briefs', 'code-root'];
    expect(labels(all)).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links', 'Briefs']);
    expect(othersItemsFor(all).map((i) => i.to)).not.toContain('/spec-briefs');
    expect(labels(['code-root'])).toEqual(['Releases']);
  });

  it('[ac:ac-menu-others-projektu-ma-pozycje-remot] 2.1.127 (M50 `8h2a734u`): with a runner host record "Remote runs" is the last item, whatever the capabilities, and leads to a workspace route', () => {
    const all = ['pages', 'entities', 'briefs'];
    expect(othersItemsFor(all, true).map((i) => i.label)).toEqual(['Plans', 'Releases', 'TODOs', 'Tags', 'Links', 'Briefs', 'Remote runs']);
    for (const caps of [[], ['code-root'], ['pages', 'skill-exposure'], undefined]) {
      const items = othersItemsFor(caps, true);
      expect(items.at(-1)).toMatchObject({ label: 'Remote runs', to: '/workspace/runs', workspaceRoute: true });
    }
    // M50 `0p15a2js`: it counts like any item — a list with only it still has the OTHERS link.
    expect(othersItemsFor([], true).map((i) => i.label)).toEqual(['Releases', 'Remote runs']);
  });

  it('[ac:ac-menu-others-projektu-nie-ma-pozycji-r] 2.1.127: without a runner host record there is no "Remote runs" item; the others keep their order', () => {
    expect(othersItemsFor(['pages', 'entities', 'briefs'], false).map((i) => i.label)).toEqual([
      'Plans',
      'Releases',
      'TODOs',
      'Tags',
      'Links',
      'Briefs',
    ]);
    expect(labels(undefined)).not.toContain('Remote runs');
  });
});
