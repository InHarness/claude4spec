// @vitest-environment happy-dom
/**
 * M50 `8aa780te` („Ekran dotykowy” → „Wysłanie”) — the one helper every send
 * site of a text field calls after a successful send: on a touch screen
 * (`(hover: none)`) with the focus in the field the focus moves into the
 * region; anywhere else nothing changes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOUCH_SCREEN_QUERY, isTouchScreen, releaseKeyboardAfterSend } from './touch-keyboard.js';

const realMatchMedia = window.matchMedia;
let touch = false;
let region: HTMLDivElement;
let field: HTMLTextAreaElement;

beforeEach(() => {
  touch = false;
  window.matchMedia = ((query: string) => ({
    matches: query === TOUCH_SCREEN_QUERY ? touch : false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  region = document.createElement('div');
  field = document.createElement('textarea');
  region.appendChild(field);
  document.body.appendChild(region);
});

afterEach(() => {
  window.matchMedia = realMatchMedia;
  region.remove();
});

describe('releaseKeyboardAfterSend', () => {
  it('[section:8aa780te] a touch screen is keyed on (hover: none)', () => {
    expect(TOUCH_SCREEN_QUERY).toBe('(hover: none)');
    expect(isTouchScreen()).toBe(false);
    touch = true;
    expect(isTouchScreen()).toBe(true);
  });

  it('[ac:ac-na-ekranie-dotykowym-wyslanie-z-pola] on a touch screen the focus leaves the field and stays in the region, not on the body', () => {
    touch = true;
    field.focus();
    releaseKeyboardAfterSend(field, region);
    expect(document.activeElement).toBe(region);
    expect(region.getAttribute('tabindex')).toBe('-1');
  });

  it('[section:8aa780te] the field may be a wrapper of the focused editor', () => {
    touch = true;
    const wrap = document.createElement('div');
    const editable = document.createElement('div');
    editable.tabIndex = 0;
    wrap.appendChild(editable);
    region.appendChild(wrap);
    editable.focus();
    releaseKeyboardAfterSend(wrap, region);
    expect(document.activeElement).toBe(region);
  });

  it('[section:8aa780te] a focusable region keeps its own tabindex', () => {
    touch = true;
    region.tabIndex = 0;
    field.focus();
    releaseKeyboardAfterSend(field, region);
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(region);
  });

  it('[ac:ac-bez-wysunietej-klawiatury-ekranowej-p] without an on-screen keyboard the field keeps its focus', () => {
    field.focus();
    releaseKeyboardAfterSend(field, region);
    expect(document.activeElement).toBe(field);
    expect(region.hasAttribute('tabindex')).toBe(false);
  });

  it('[section:8aa780te] with the focus elsewhere (no keyboard up for this field) nothing moves', () => {
    touch = true;
    const other = document.createElement('input');
    document.body.appendChild(other);
    other.focus();
    releaseKeyboardAfterSend(field, region);
    expect(document.activeElement).toBe(other);
    other.remove();
  });
});
