// @vitest-environment happy-dom
/**
 * 2.1.176 — `<ChatEdgeAffordance />`, the chat toggle at the right edge (M50
 * `8h2a734u` „Host overlaya czatu” / „Wąskie okno”): on a wide window it is
 * gone while the chat is open; on a narrow window it stays visible over the
 * open chat overlay, keeps closing it, and its touch area is at least the
 * size of the rail's sidebar button.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatEdgeAffordance, CHAT_EDGE_WIDTH } from './ChatEdgeAffordance.js';
import { useChatStore } from '../state/chat.js';
import { NARROW_CHAT_HANDLE_Z, NARROW_OVERLAY_Z, NARROW_WINDOW_QUERY } from '../hooks/useNarrowWindow.js';
import { TYPE_RAIL_WIDTH } from './workspace/TypeRail.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let narrow = false;
const realMatchMedia = window.matchMedia;

const handle = () => host.querySelector<HTMLButtonElement>('[data-testid="chat-edge-affordance"]');
const touchArea = () => host.querySelector<HTMLElement>('[data-testid="chat-edge-touch-area"]');
const render = () => act(() => root.render(createElement(ChatEdgeAffordance)));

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
  it('[section:8h2a734u] on a wide window the handle opens the chat and is gone while the chat is open; it has no extended touch area', () => {
    render();
    expect(handle()).not.toBeNull();
    expect(handle()!.getAttribute('title')).toBe('Open chat');
    expect(touchArea()).toBeNull();
    act(() => handle()!.click());
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(handle()).toBeNull();
  });

  it('[ac:ac-na-waskim-oknie-otwarty-overlay-czatu] [section:8h2a734u] on a narrow window the handle stays visible over the open chat overlay, above it, and keeps closing it', () => {
    narrow = true;
    useChatStore.setState({ chatOpen: true });
    render();
    const button = handle()!;
    expect(button).not.toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Close chat');
    expect(Number(button.style.zIndex)).toBe(NARROW_CHAT_HANDLE_Z);
    expect(NARROW_CHAT_HANDLE_Z).toBeGreaterThan(NARROW_OVERLAY_Z);
    expect(NARROW_CHAT_HANDLE_Z).toBeLessThan(1100);

    act(() => button.click());
    expect(useChatStore.getState().chatOpen).toBe(false);
    expect(handle()!.getAttribute('aria-label')).toBe('Open chat');
  });

  it('[ac:ac-na-waskim-oknie-obszar-dotyku-uchwytu] [section:8h2a734u] on a narrow window the handle looks the same, but its touch area is at least the size of the sidebar button', () => {
    narrow = true;
    render();
    const button = handle()!;
    // The look is unchanged: the same visual width as on a wide window.
    expect(button.style.width).toBe(`${CHAT_EDGE_WIDTH}px`);
    // The sidebar button: the rail width minus its `mx-1` margins, at least 40 px tall.
    expect(button.style.minHeight).toBe('40px');
    const area = touchArea()!;
    expect(area).not.toBeNull();
    expect(button.contains(area)).toBe(true);
    expect(area.getAttribute('aria-hidden')).toBe('true');
    expect(area.style.width).toBe(`${TYPE_RAIL_WIDTH - 8}px`);
    expect(TYPE_RAIL_WIDTH - 8).toBeGreaterThanOrEqual(CHAT_EDGE_WIDTH);
  });
});
