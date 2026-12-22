// @vitest-environment happy-dom
/**
 * 2.1.176 / 2.2.26 — `<ChatEdgeAffordance />`, the chat toggle at the right edge
 * (M50 `8h2a734u` „Host overlaya czatu” / „Wąskie okno”): while the chat is open
 * there is no handle, on a wide and on a narrow window alike; while it is closed
 * the handle only opens the chat. On a narrow window it looks as on a wide one,
 * and its touch area is at least the size of the rail's sidebar button, grown on
 * the handle itself — never over the content next to it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatEdgeAffordance, CHAT_EDGE_NARROW_TOUCH_WIDTH, CHAT_EDGE_WIDTH } from './ChatEdgeAffordance.js';
import { useChatStore } from '../state/chat.js';
import { NARROW_WINDOW_QUERY } from '../hooks/useNarrowWindow.js';
import { TYPE_RAIL_WIDTH } from './workspace/TypeRail.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let narrow = false;
const realMatchMedia = window.matchMedia;

const handle = () => host.querySelector<HTMLButtonElement>('[data-testid="chat-edge-affordance"]');
const visual = () => host.querySelector<HTMLElement>('[data-testid="chat-edge-visual"]');
const render = () => act(() => root.render(createElement(ChatEdgeAffordance)));

/** Every element inside the handle positioned out of the flow — a hit box that could stick out. */
const positionedDescendants = (el: Element) =>
  Array.from(el.querySelectorAll<HTMLElement>('*')).filter((d) =>
    ['absolute', 'fixed'].includes(d.style.position) || /(^|\s)(absolute|fixed)(\s|$)/.test(d.className),
  );

beforeEach(() => {
  narrow = false;
  window.matchMedia = ((query: string) => ({
    matches: query === NARROW_WINDOW_QUERY ? narrow : false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  useChatStore.setState({ chatOpen: false });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.matchMedia = realMatchMedia;
});

describe('the chat edge handle (M50 8h2a734u)', () => {
  it('[section:8h2a734u] on a wide window the handle opens the chat and is gone while the chat is open; it keeps its width', () => {
    render();
    expect(handle()).not.toBeNull();
    expect(handle()!.getAttribute('title')).toBe('Open chat');
    expect(handle()!.style.width).toBe(`${CHAT_EDGE_WIDTH}px`);
    act(() => handle()!.click());
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(handle()).toBeNull();
  });

  it('[ac:ac-na-waskim-oknie-przy-otwartym-overlay-2] [section:8h2a734u] on a narrow window the handle is not rendered while the chat overlay is open', () => {
    narrow = true;
    useChatStore.setState({ chatOpen: true });
    render();
    expect(handle()).toBeNull();
    expect(host.childElementCount).toBe(0);

    act(() => useChatStore.setState({ chatOpen: false }));
    expect(handle()).not.toBeNull();
  });

  it('[section:8h2a734u] on a narrow window the closed handle only opens the chat overlay', () => {
    narrow = true;
    render();
    const button = handle()!;
    expect(button.getAttribute('aria-label')).toBe('Open chat');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    act(() => button.click());
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(handle()).toBeNull();
  });

  it('[ac:ac-na-waskim-oknie-obszar-dotyku-uchwytu] [section:8h2a734u] on a narrow window the handle looks the same, but its touch area is at least the size of the sidebar button', () => {
    narrow = true;
    render();
    const button = handle()!;
    // The look is unchanged: the visible part has the wide window's width.
    expect(visual()!.style.width).toBe(`${CHAT_EDGE_WIDTH}px`);
    // The sidebar button: the rail width minus its `mx-1` margins, at least 40 px tall.
    expect(CHAT_EDGE_NARROW_TOUCH_WIDTH).toBe(TYPE_RAIL_WIDTH - 8);
    expect(CHAT_EDGE_NARROW_TOUCH_WIDTH).toBeGreaterThanOrEqual(CHAT_EDGE_WIDTH);
    expect(button.style.width).toBe(`${CHAT_EDGE_NARROW_TOUCH_WIDTH}px`);
    expect(button.style.minHeight).toBe('40px');
  });

  it('[ac:ac-obszar-dotyku-uchwytu-czatu-nie-zacho] [section:8h2a734u] the handle\'s touch area is its own box in the row — nothing inside it sticks out over the outlet or the overlay', () => {
    for (const isNarrow of [false, true]) {
      narrow = isNarrow;
      render();
      const button = handle()!;
      // The button itself stays in the flow and never shrinks into its neighbours…
      expect(button.style.position).toBe('');
      expect(button.style.flexShrink).toBe('0');
      // …and no absolutely positioned hit box extends it beyond its own edges.
      expect(positionedDescendants(button)).toEqual([]);
      // The visible part sits inside the button, at the window edge side.
      expect(button.contains(visual() ?? button)).toBe(true);
      act(() => root.unmount());
      root = createRoot(host);
    }
  });
});
