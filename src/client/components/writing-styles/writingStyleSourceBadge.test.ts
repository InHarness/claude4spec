/**
 * 2.1.17 — M15 `ssh0om79`: both style selection surfaces badge every style with
 * the label of its `source`, read from the ONE shared map
 * (`WRITING_STYLE_SOURCE_BADGE`):
 *  - the `Writing style` select of the settings page (M15 L17 `m6ukdbsc`);
 *  - the onboarding style cards (M16 `os387tmx`), listing styles of every
 *    registry source of the selectable set.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WritingStyleSummary } from '../../../shared/writing-styles.js';

const AVAILABLE: WritingStyleSummary[] = vi.hoisted((): WritingStyleSummary[] => [
  { slug: 'layered-vertical-slices', title: 'Layered Vertical Slices', description: 'From a plugin.', language: 'en', source: 'plugin' },
  { slug: 'project-voice', title: 'Project Voice', description: 'This project.', language: 'en', source: 'project-rooted' },
  { slug: 'house-rules', title: 'House Rules', description: 'Attached.', language: 'en', source: 'project-exposed' },
]);

const EXPECTED_BADGE: Record<string, string> = {
  'layered-vertical-slices': 'plugin',
  'project-voice': 'project skill',
  'house-rules': 'attached project',
};

vi.mock('../../hooks/useWritingStyles.js', () => ({
  useWritingStyles: () => ({ data: { active: null, available: AVAILABLE } }),
}));

import { WRITING_STYLE_SETTINGS } from './writingStyleSettings.js';
import { WritingStyleList } from '../onboarding/WritingStyleList.js';

describe('writing style source badge on both selection surfaces (M15 ssh0om79, 2.1.17)', () => {
  it('[section:m6ukdbsc] the settings `Writing style` select offers every available style, each option carrying its source badge from the M15 map', () => {
    const element = WRITING_STYLE_SETTINGS.elements!.find((e) => e.id === 'writing-style')!;
    expect(element.kind).toBe('select');
    expect(element.label).toBe('Writing style');
    const options = element.useOptions!()!;
    expect(options.map((o) => o.value)).toEqual(AVAILABLE.map((s) => s.slug));
    for (const s of AVAILABLE) {
      const option = options.find((o) => o.value === s.slug)!;
      expect(option.label, s.slug).toBe(`${s.title} — ${EXPECTED_BADGE[s.slug]}`);
    }
    // `None` stays the null option, saved as null.
    expect(element.nullOption).toBeTruthy();
  });

  it('[section:os387tmx] the onboarding cards list the styles of every registry source and each card carries its source badge from the same M15 map', () => {
    const html = renderToStaticMarkup(
      createElement(WritingStyleList, { available: AVAILABLE, selection: undefined, onSelect: () => {} }),
    );
    // One card (radio) per style of every source, plus the `None` card.
    // React's server renderer emits an <input>'s `value`/`checked` after its other
    // attributes (`type, name, class, value`), so read each attribute independently.
    const radios = [...html.matchAll(/<input\b[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => /\btype="radio"/.test(tag) && /\bname="writing-style"/.test(tag))
      .map((tag) => /\bvalue="([^"]*)"/.exec(tag)?.[1]);
    expect(radios).toEqual([...AVAILABLE.map((s) => s.slug), '__none__']);
    // Each style card carries its own source badge, next to its title.
    const cards = html.split('<label').slice(1);
    for (const [i, s] of AVAILABLE.entries()) {
      const card = cards[i]!;
      expect(card, s.slug).toContain(`>${s.title}</span>`);
      expect(card, s.slug).toContain(`>${EXPECTED_BADGE[s.slug]}</span>`);
      for (const [slug, other] of Object.entries(EXPECTED_BADGE)) {
        if (slug !== s.slug) expect(card, `${s.slug} not ${other}`).not.toContain(`>${other}</span>`);
      }
    }
    // The `None` card carries no badge.
    for (const label of Object.values(EXPECTED_BADGE)) expect(cards[AVAILABLE.length]).not.toContain(`>${label}</span>`);
  });

  it('[ac:ac-styl-user-authored-z-claude-skills-po] a local style of the project (source `project-rooted`) is a card of the onboarding style list, carrying the source label `project skill`', () => {
    const local = AVAILABLE.find((s) => s.source === 'project-rooted')!;
    const html = renderToStaticMarkup(
      createElement(WritingStyleList, { available: AVAILABLE, selection: undefined, onSelect: () => {} }),
    );
    const cards = html.split('<label').slice(1);
    const card = cards.find((c) => new RegExp(`\\bvalue="${local.slug}"`).test(c));
    expect(card, 'the project-rooted style has its own card').toBeDefined();
    expect(card).toContain(`>${local.title}</span>`);
    expect(card).toContain('>project skill</span>');
    // No other source's label on that card, and no `yours` anywhere: the `user` source is gone.
    for (const label of ['plugin', 'attached project', 'built-in']) expect(card).not.toContain(`>${label}</span>`);
    expect(html).not.toContain('>yours</span>');
  });
});
