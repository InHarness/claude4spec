// @vitest-environment happy-dom
/**
 * M13 `2qh6z9fc` / `5yr06jez` — a chip of a type whose plugin is inactive in the
 * project never reaches the type's slot: the host draws its own broken chip,
 * which has no handler. A click on it therefore dispatches nothing — in
 * particular not the entity-overlay event that would open
 * `CodeSnippetFullscreen`. (The other broken branch — a slug resolved to `null`
 * — is the type's own chip, covered end to end in `tests/e2e/code-snippet.test.ts`.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BlockBrokenChip, InlineBrokenChip } from './BrokenChip.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

/** Types of the non-click events dispatched on `window` — what an open handler would send. */
function customEvents(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls
    .map(([e]) => e as Event)
    .filter((e) => e.type !== 'click')
    .map((e) => e.type);
}

describe('host broken chip of an inactive plugin', () => {
  it('[ac:ac-klik-na-broken-chipie-nie-otwiera-ful] a click on the inline broken chip of an inactive code-snippet type dispatches no event', () => {
    act(() =>
      root.render(createElement(InlineBrokenChip, { category: 'inactive-plugin', type: 'code-snippet', slug: 'snip-1' })),
    );
    const chip = host.querySelector('[data-broken-category="inactive-plugin"]') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain('[broken: snip-1]');
    expect(host.querySelector('button, [role="button"]')).toBeNull();

    // The overlay that shows `CodeSnippetFullscreen` opens only on a custom
    // event dispatched on `window`; a broken chip must dispatch none. (The
    // click itself may bubble to `window` — that one is not counted.)
    const spy = vi.spyOn(window, 'dispatchEvent');
    act(() => chip.click());
    act(() => (chip.firstElementChild as HTMLElement | null)?.click());

    expect(customEvents(spy)).toEqual([]);
  });

  it('[ac:ac-klik-na-broken-chipie-nie-otwiera-ful] a click on the block broken chip dispatches no event either', () => {
    act(() =>
      root.render(createElement(BlockBrokenChip, { category: 'inactive-plugin', type: 'code-snippet', slug: 'snip-1' })),
    );
    const chip = host.querySelector('[data-broken-category="inactive-plugin"]') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(host.querySelector('button, [role="button"]')).toBeNull();

    const spy = vi.spyOn(window, 'dispatchEvent');
    act(() => chip.click());
    expect(customEvents(spy)).toEqual([]);
  });
});
