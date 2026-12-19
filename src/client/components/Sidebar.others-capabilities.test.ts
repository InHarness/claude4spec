/**
 * 2.1.77 (M18 `rxlzqki1`) — the "Tags" item of OTHERS inherits M18's
 * requirement `entities`: a project without the capability has no Tags item;
 * the other items stay in their order.
 *
 * 2.1.193 (M50 `8h2a734u` / `0p15a2js`): OTHERS is TODOs → Tags → Links →
 * Remote runs; Plans, Briefs and Releases moved to the `Skróty` slot, whose
 * links follow `plans` and `briefs` (Releases needs no capability).
 *
 * 2.2.8 (M50 `0p15a2js`, brief §14): items drop out by subject, never by
 * project type. The type-based cases ("spec OTHERS has no Plans / Releases",
 * "Codebase OTHERS has no Briefs") are retired; the cases below name the
 * subjects only.
 */
import { describe, expect, it } from 'vitest';
import { othersItemsFor, shortcutItemsFor } from './Sidebar.js';

const labels = (caps: readonly string[] | undefined) => othersItemsFor(caps).map((i) => i.label);
const shortcuts = (caps: readonly string[] | undefined) => shortcutItemsFor(caps).map((i) => i.label);

describe('OTHERS items by capability (2.1.77)', () => {
  it('without `entities` there is no "Tags" item', () => {
    expect(labels(['pages', 'plans', 'briefs'])).toEqual(['TODOs', 'Links']);
  });

  it('with `entities` (or no capability list read yet) "Tags" stays in its place', () => {
    expect(labels(['pages', 'plans', 'entities', 'briefs'])).toEqual(['TODOs', 'Tags', 'Links']);
    expect(labels(undefined)).toEqual(['TODOs', 'Tags', 'Links']);
  });

  it('[goal:pages-capability] without `pages` OTHERS has no TODOs or Links (M08, M14)', () => {
    expect(labels([])).toEqual([]);
    expect(labels(['pages'])).toEqual(['TODOs', 'Links']);
  });

  it('[ac:ac-w-projekcie-typu-skill-w-workspace-be-2] a project with `pages` and without `entities`, in a workspace without a runner host, shows TODOs, Links', () => {
    for (const subjects of [['pages'], ['pages', 'plans'], ['pages', 'briefs', 'sources'], ['pages', 'plans', 'briefs', 'skills']]) {
      expect(othersItemsFor(subjects, false).map((i) => i.label)).toEqual(['TODOs', 'Links']);
    }
  });

  it('[section:0p15a2js] Tags needs `entities`; TODOs and Links need `pages` — each drops out alone, the others keep their order', () => {
    expect(labels(['entities'])).toEqual(['Tags']);
    expect(labels(['pages', 'entities'])).toEqual(['TODOs', 'Tags', 'Links']);
    expect(othersItemsFor(['entities']).map((i) => i.to)).toEqual(['/tags']);
    expect(othersItemsFor(['pages']).map((i) => i.to)).toEqual(['/todos', '/links']);
  });

  it('[section:8h2a734u] OTHERS never carries Plans, Briefs or Releases, whatever the subjects — they are `Skróty` links', () => {
    for (const subjects of [undefined, [], ['pages', 'entities', 'plans', 'briefs', 'sources']]) {
      expect(labels(subjects)).not.toContain('Plans');
      expect(labels(subjects)).not.toContain('Briefs');
      expect(labels(subjects)).not.toContain('Releases');
      expect(othersItemsFor(subjects, true).map((i) => i.to)).not.toContain('/releases');
    }
  });

  it('[section:0p15a2js] the subjects `plans`, `briefs` and `sources` give no OTHERS item', () => {
    expect(labels(['plans', 'briefs', 'sources'])).toEqual([]);
  });

  it('2.1.121 (M64): no "Spec briefs" item; the subject `sources` alone gives no OTHERS item', () => {
    const all = ['pages', 'plans', 'entities', 'briefs', 'sources'];
    expect(labels(all)).toEqual(['TODOs', 'Tags', 'Links']);
    expect(othersItemsFor(all).map((i) => i.to)).not.toContain('/spec-briefs');
    expect(labels(['sources'])).toEqual([]);
  });

  it('[ac:ac-menu-others-projektu-ma-pozycje-remot] 2.1.127 (M50 `8h2a734u`): with a runner host record "Remote runs" is the last item, whatever the capabilities, and leads to a workspace route', () => {
    const all = ['pages', 'plans', 'entities', 'briefs'];
    expect(othersItemsFor(all, true).map((i) => i.label)).toEqual(['TODOs', 'Tags', 'Links', 'Remote runs']);
    for (const caps of [[], ['sources'], ['pages', 'skill-exposure', 'plans'], undefined]) {
      const items = othersItemsFor(caps, true);
      expect(items.at(-1)).toMatchObject({ label: 'Remote runs', to: '/workspace/runs', workspaceRoute: true });
    }
    // M50 `0p15a2js`: it counts like any item — a list with only it still has the OTHERS link.
    expect(othersItemsFor([], true).map((i) => i.label)).toEqual(['Remote runs']);
  });

  it('[ac:ac-menu-others-projektu-nie-ma-pozycji-r] 2.1.127: without a runner host record there is no "Remote runs" item; the others keep their order', () => {
    expect(othersItemsFor(['pages', 'plans', 'entities', 'briefs'], false).map((i) => i.label)).toEqual([
      'TODOs',
      'Tags',
      'Links',
    ]);
    expect(labels(undefined)).not.toContain('Remote runs');
  });
});

describe('`Skróty` links by capability (M50 `0p15a2js`, 2.1.193)', () => {
  it('the closed list is Plans → Briefs → Releases', () => {
    expect(shortcuts(undefined)).toEqual(['Plans', 'Briefs', 'Releases']);
    expect(shortcutItemsFor(undefined).map((i) => i.to)).toEqual(['/plans', '/briefs', '/releases']);
  });

  it('[ac:ac-w-projekcie-z-mozliwoscia-plans-slot] with `plans` the slot has "Plans" leading to /plans', () => {
    expect(shortcutItemsFor(['plans']).find((i) => i.label === 'Plans')?.to).toBe('/plans');
  });

  it('[ac:ac-w-projekcie-z-mozliwoscia-briefs-slot] with `briefs` the slot has "Briefs" leading to /briefs', () => {
    expect(shortcutItemsFor(['briefs']).find((i) => i.label === 'Briefs')?.to).toBe('/briefs');
  });

  it('[ac:ac-link-releases-w-slocie-skroty-prowadz] "Releases" needs no capability and leads to /releases — the slot is never empty', () => {
    for (const caps of [[], ['sources'], ['workflow'], ['pages', 'entities', 'plans', 'briefs'], ['plans'], ['briefs']]) {
      expect(shortcutItemsFor(caps).find((i) => i.label === 'Releases')?.to).toBe('/releases');
    }
  });

  it('[ac:ac-w-projekcie-typu-codebase-slot-skroty] a project with `briefs` and without `plans` shows Briefs, Releases', () => {
    expect(shortcuts(['briefs'])).toEqual(['Briefs', 'Releases']);
    expect(shortcuts(['sources', 'briefs', 'patches'])).toEqual(['Briefs', 'Releases']);
  });

  it('[ac:ac-w-projekcie-typu-skill-slot-skroty-po] [ac:ac-w-projekcie-typu-skill-slot-skroty-si] a project with `plans` and without `briefs` shows Plans, Releases — no "Briefs"', () => {
    expect(shortcuts(['plans'])).toEqual(['Plans', 'Releases']);
    expect(shortcuts(['pages', 'plans', 'skills'])).toEqual(['Plans', 'Releases']);
  });

  it('[ac:ac-w-projekcie-typu-workflow-sidebar-nie] a project without `plans` has no "Plans" link', () => {
    for (const subjects of [[], ['workflow'], ['pages', 'entities', 'briefs']]) {
      expect(shortcuts(subjects)).not.toContain('Plans');
    }
    expect(shortcuts(['pages', 'entities', 'briefs'])).toEqual(['Briefs', 'Releases']);
  });

  it('[section:0p15a2js] with both `plans` and `briefs` the slot is Plans, Briefs, Releases', () => {
    expect(shortcuts(['plans', 'briefs'])).toEqual(['Plans', 'Briefs', 'Releases']);
  });
});
