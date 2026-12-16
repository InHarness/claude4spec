/**
 * 2.1.77 (M18 `rxlzqki1`) — the "Tags" item of OTHERS inherits M18's
 * requirement `entities`: a project without the capability has no Tags item;
 * the other items stay in their order.
 *
 * 2.1.193 (M50 `8h2a734u` / `0p15a2js`): OTHERS is TODOs → Tags → Links →
 * Remote runs; Plans, Briefs and Releases moved to the `Skróty` slot, whose
 * links follow `plans` and `briefs` (Releases needs no capability).
 */
import { describe, expect, it } from 'vitest';
import { othersItemsFor, shortcutItemsFor } from './Sidebar.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../server/project-types/entries.js';

const labels = (caps: readonly string[] | undefined) => othersItemsFor(caps).map((i) => i.label);
const shortcuts = (caps: readonly string[] | undefined) => shortcutItemsFor(caps).map((i) => i.label);
const capsOf = (slug: string) => [...HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug)!.capabilities];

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

  it('[ac:ac-w-projekcie-typu-spec-menu-others-sid] [ac:ac-w-projekcie-typu-spec-menu-others-sid-2] in a spec project OTHERS has neither "Plans" nor "Releases"', () => {
    expect(labels(capsOf('spec'))).not.toContain('Plans');
    expect(labels(capsOf('spec'))).not.toContain('Releases');
    expect(othersItemsFor(capsOf('spec')).map((i) => i.to)).not.toContain('/releases');
  });

  it('[ac:ac-w-projekcie-typu-codebase-menu-others] in a Codebase project OTHERS has no "Briefs" item', () => {
    expect(labels(capsOf('codebase'))).not.toContain('Briefs');
    expect(labels(capsOf('codebase'))).toEqual([]);
  });

  it('[ac:ac-w-projekcie-typu-skill-w-workspace-be-2] in a `skill` project without a runner host record OTHERS is TODOs, Links', () => {
    expect(othersItemsFor(capsOf('skill'), false).map((i) => i.label)).toEqual(['TODOs', 'Links']);
  });

  it('2.1.121 (M64): no "Spec briefs" item; `code-root` alone gives no OTHERS item', () => {
    const all = ['pages', 'plans', 'entities', 'briefs', 'code-root'];
    expect(labels(all)).toEqual(['TODOs', 'Tags', 'Links']);
    expect(othersItemsFor(all).map((i) => i.to)).not.toContain('/spec-briefs');
    expect(labels(['code-root'])).toEqual([]);
  });

  it('[ac:ac-menu-others-projektu-ma-pozycje-remot] 2.1.127 (M50 `8h2a734u`): with a runner host record "Remote runs" is the last item, whatever the capabilities, and leads to a workspace route', () => {
    const all = ['pages', 'plans', 'entities', 'briefs'];
    expect(othersItemsFor(all, true).map((i) => i.label)).toEqual(['TODOs', 'Tags', 'Links', 'Remote runs']);
    for (const caps of [[], ['code-root'], ['pages', 'skill-exposure', 'plans'], undefined]) {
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
    for (const caps of [[], ['code-root'], ['workflow'], capsOf('spec')]) {
      expect(shortcutItemsFor(caps).find((i) => i.label === 'Releases')?.to).toBe('/releases');
    }
  });

  it('[ac:ac-w-projekcie-typu-codebase-slot-skroty] a Codebase project shows Briefs, Releases', () => {
    expect(shortcuts(capsOf('codebase'))).toEqual(['Briefs', 'Releases']);
  });

  it('[ac:ac-w-projekcie-typu-skill-slot-skroty-po] [ac:ac-w-projekcie-typu-skill-slot-skroty-si] a `skill` project shows Plans, Releases — no "Briefs"', () => {
    expect(shortcuts(capsOf('skill'))).toEqual(['Plans', 'Releases']);
  });

  it('[ac:ac-w-projekcie-typu-workflow-sidebar-nie] a Workflow project has no "Plans" link', () => {
    expect(shortcuts(capsOf('workflow'))).not.toContain('Plans');
    expect(labels(capsOf('workflow'))).not.toContain('Plans');
  });
});
