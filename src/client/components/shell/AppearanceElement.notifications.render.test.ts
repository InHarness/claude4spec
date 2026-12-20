// @vitest-environment happy-dom
/**
 * M50 `40q8acam` — the Notifications element of the `#appearance` card: a
 * `custom` element of weight 20 (after Theme, 10), stored outside the file in
 * `c4s:settings:notifications` (`{v:1, data}`). Off by default (no key);
 * turning it off stores `{v:1,data:false}` at once; it takes no part in the
 * card's common save and calls no route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { APPEARANCE_SETTINGS } from './AppearanceElement.js';
import { assembleSettings, EFFECT, elementKeys } from '../settings/registry.js';
import { NOTIFICATIONS_PREF_KEY } from '../../lib/thread-notifications.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let fetchSpy: ReturnType<typeof vi.fn>;

function installNotification(permission: NotificationPermission) {
  const requestPermission = vi.fn(async () => permission);
  const Fake = Object.assign(function FakeNotification() {}, { permission, requestPermission });
  vi.stubGlobal('Notification', Fake);
  return requestPermission;
}

beforeEach(() => {
  window.localStorage.clear();
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  fetchSpy = vi.fn(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetchSpy);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function renderNotifications() {
  const decl = APPEARANCE_SETTINGS.elements!.find((e) => e.id === 'notifications')!;
  await act(async () => {
    root.render(createElement(decl.component!, {} as never));
  });
}

const toggle = () => host.querySelector<HTMLInputElement>('input[role="switch"]')!;

describe('Appearance — Notifications (M50 40q8acam)', () => {
  it('[ac:ac-element-notifications-w-appearance-je] with an empty localStorage the switch is off, the element sits after Theme, says "Applies immediately." and calls no route; turning it off stores {v:1,data:false} at once', async () => {
    installNotification('default');

    const [card] = assembleSettings([APPEARANCE_SETTINGS], 'workspace');
    expect(card!.decl.anchor).toBe('appearance');
    expect(card!.elements.map((e) => [e.id, e.weight, e.kind])).toEqual([
      ['theme', 10, 'custom'],
      ['notifications', 20, 'custom'],
    ]);
    const decl = card!.elements[1]!;
    expect(decl.owner).toBe('app-shell');
    expect(elementKeys(decl)).toEqual([]);

    await renderNotifications();
    expect(toggle()).not.toBeNull();
    expect(toggle().checked).toBe(false);
    expect(toggle().disabled).toBe(false);
    expect(host.textContent).toContain(EFFECT.immediate);
    expect(host.textContent).toContain('Applies immediately.');
    expect(window.localStorage.getItem(NOTIFICATIONS_PREF_KEY)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[ac:ac-element-notifications-w-appearance-je] turning the switch off stores {v:1,data:false} at once without asking the browser or calling a route', async () => {
    const requestPermission = installNotification('granted');
    window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, JSON.stringify({ v: 1, data: true }));

    await renderNotifications();
    expect(toggle().checked).toBe(true);

    await act(async () => {
      toggle().click();
    });
    expect(toggle().checked).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(NOTIFICATIONS_PREF_KEY)!)).toEqual({ v: 1, data: false });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[ac:ac-wlaczenie-elementu-notifications-pros] turning the switch on asks the browser once; a granted permission stores {v:1,data:true} and the switch is on', async () => {
    const requestPermission = installNotification('default');
    requestPermission.mockImplementation(async () => 'granted');

    await renderNotifications();
    expect(toggle().checked).toBe(false);

    await act(async () => {
      toggle().click();
    });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem(NOTIFICATIONS_PREF_KEY)!)).toEqual({ v: 1, data: true });
    expect(toggle().checked).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[ac:ac-wlaczenie-elementu-notifications-pros] a dismissed prompt (default) leaves the switch off and stores nothing as true', async () => {
    const requestPermission = installNotification('default');

    await renderNotifications();
    await act(async () => {
      toggle().click();
    });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(toggle().checked).toBe(false);
    const raw = window.localStorage.getItem(NOTIFICATIONS_PREF_KEY);
    expect(raw === null ? null : JSON.parse(raw).data).not.toBe(true);
  });

  it('[ac:ac-wlaczenie-elementu-notifications-pros] a denied prompt leaves the switch off, stores nothing as true and shows the blocked state', async () => {
    const requestPermission = installNotification('default');
    requestPermission.mockImplementation(async () => 'denied');

    await renderNotifications();
    await act(async () => {
      toggle().click();
    });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(toggle().checked).toBe(false);
    expect(toggle().disabled).toBe(true);
    expect(host.textContent).toContain('Notifications are blocked in your browser settings.');
    const raw = window.localStorage.getItem(NOTIFICATIONS_PREF_KEY);
    expect(raw === null ? null : JSON.parse(raw).data).not.toBe(true);
  });

  it('[ac:ac-przy-zablokowanej-zgodzie-przegladark] with Notification.permission "denied" the switch is disabled and off, and the element says "Notifications are blocked in your browser settings."', async () => {
    const requestPermission = installNotification('denied');
    // Even a stored `true` does not turn the element on while the browser blocks it.
    window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, JSON.stringify({ v: 1, data: true }));

    await renderNotifications();
    expect(toggle().disabled).toBe(true);
    expect(toggle().checked).toBe(false);
    expect(host.textContent).toContain('Notifications are blocked in your browser settings.');
    expect(host.textContent).not.toContain('Notifications need HTTPS or localhost.');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[ac:ac-bez-secure-context-element-notificati] with window.isSecureContext false the switch is disabled and off, the element says "Notifications need HTTPS or localhost." and never asks the browser', async () => {
    const requestPermission = installNotification('granted');
    window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, JSON.stringify({ v: 1, data: true }));
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });

    await renderNotifications();
    expect(toggle().disabled).toBe(true);
    expect(toggle().checked).toBe(false);
    expect(host.textContent).toContain('Notifications need HTTPS or localhost.');
    expect(host.textContent).not.toContain('Notifications are blocked in your browser settings.');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[ac:ac-bez-secure-context-element-notificati] the unavailable state wins over a blocked permission', async () => {
    const requestPermission = installNotification('denied');
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });

    await renderNotifications();
    expect(toggle().disabled).toBe(true);
    expect(host.textContent).toContain('Notifications need HTTPS or localhost.');
    expect(host.textContent).not.toContain('Notifications are blocked in your browser settings.');
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('[ac:ac-bez-secure-context-element-notificati] without the Notification API the element is unavailable', async () => {
    vi.stubGlobal('Notification', undefined);

    await renderNotifications();
    expect(toggle().disabled).toBe(true);
    expect(toggle().checked).toBe(false);
    expect(host.textContent).toContain('Notifications need HTTPS or localhost.');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
