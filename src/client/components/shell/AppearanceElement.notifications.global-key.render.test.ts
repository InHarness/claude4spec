// @vitest-environment happy-dom
/**
 * M50 `l5stlocs` (rule 6) + `40q8acam` — `c4s:settings:notifications` is a
 * GLOBAL key: no `::<projectScope>` suffix, envelope `{v:1, data}`, default
 * off. A write from the `#appearance` Notifications element in project A's tab
 * lands under exactly `c4s:settings:notifications` and reads the same in
 * project B and on the workspace route (no `window.__C4S_PROJECT__`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'c4s:settings:notifications';

type Page = Awaited<ReturnType<typeof freshPage>>;

let host: HTMLDivElement;
let mounted: { page: Page; root: import('react-dom/client').Root } | null = null;

function installNotification(permission: NotificationPermission) {
  const requestPermission = vi.fn(async () => permission);
  const Fake = Object.assign(function FakeNotification() {}, { permission, requestPermission });
  vi.stubGlobal('Notification', Fake);
  return requestPermission;
}

/**
 * A fresh page load: the injected project global first, then the modules —
 * React included, so the element and the root share one React instance.
 */
async function freshPage(projectId: string | null) {
  if (projectId === null) delete window.__C4S_PROJECT__;
  else window.__C4S_PROJECT__ = { id: projectId };
  vi.resetModules();
  const react = await import('react');
  const reactDom = await import('react-dom/client');
  const persisted = await import('../../state/persisted.js');
  const prefs = await import('../../lib/thread-notifications.js');
  const appearance = await import('./AppearanceElement.js');
  return { react, reactDom, persisted, prefs, appearance };
}

async function renderNotifications(page: Page) {
  unmount();
  const decl = page.appearance.APPEARANCE_SETTINGS.elements!.find((e) => e.id === 'notifications')!;
  const root = page.reactDom.createRoot(host);
  mounted = { page, root };
  await page.react.act(async () => {
    root.render(page.react.createElement(decl.component!, {} as never));
  });
}

async function clickToggle(page: Page) {
  await page.react.act(async () => {
    toggle().click();
  });
}

function unmount() {
  if (!mounted) return;
  const { page, root } = mounted;
  page.react.act(() => root.unmount());
  mounted = null;
}

/** Every localStorage key that starts with the notifications key (bare or suffixed). */
const notificationKeys = () =>
  Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)).filter(
    (k): k is string => k !== null && k.startsWith(KEY),
  );

const toggle = () => host.querySelector<HTMLInputElement>('input[role="switch"]')!;

beforeEach(() => {
  window.localStorage.clear();
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  unmount();
  host.remove();
  delete window.__C4S_PROJECT__;
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('c4s:settings:notifications is a global key (M50 l5stlocs)', () => {
  it('[ac:ac-globalne-klucze-c4s-settings-theme-c4s] a write from the element in project A lands under exactly c4s:settings:notifications as {v:1,data} and reads the same in project B and on the workspace route', async () => {
    // Project A's tab: turn the element on (permission granted).
    const requestPermission = installNotification('default');
    requestPermission.mockImplementation(async () => 'granted');
    const a = await freshPage('project-a');
    expect(a.persisted.PROJECT_SCOPE).toBe('project-a');
    expect(a.prefs.NOTIFICATIONS_PREF_KEY).toBe(KEY);
    await renderNotifications(a);
    expect(toggle().checked).toBe(false);
    await clickToggle(a);
    expect(toggle().checked).toBe(true);

    // Exactly the bare key, never a project-suffixed one.
    expect(notificationKeys()).toEqual([KEY]);
    expect(window.localStorage.getItem(a.persisted.projectKey(KEY))).toBeNull();
    expect(window.localStorage.getItem(`${KEY}::project-a`)).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({ v: 1, data: true });

    // Project B's tab (the permission is per origin): same value, element on.
    installNotification('granted');
    const b = await freshPage('project-b');
    expect(b.persisted.PROJECT_SCOPE).toBe('project-b');
    expect(b.prefs.readNotificationsPref()).toBe(true);
    await renderNotifications(b);
    expect(toggle().checked).toBe(true);

    // Turning it off in B writes the same bare key …
    await clickToggle(b);
    expect(toggle().checked).toBe(false);
    expect(notificationKeys()).toEqual([KEY]);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({ v: 1, data: false });

    // … which the workspace route (no project global, scope 'default') reads as well.
    const ws = await freshPage(null);
    expect(ws.persisted.PROJECT_SCOPE).toBe('default');
    expect(ws.prefs.readNotificationsPref()).toBe(false);
    await renderNotifications(ws);
    expect(toggle().checked).toBe(false);
    window.localStorage.setItem(KEY, JSON.stringify({ v: 1, data: true }));
    expect(ws.prefs.readNotificationsPref()).toBe(true);
    expect(notificationKeys()).toEqual([KEY]);
  });

  it('[ac:ac-globalne-klucze-c4s-settings-theme-c4s] with no key the preference defaults to false in every project and on the workspace route', async () => {
    for (const id of ['project-a', 'project-b', null]) {
      const page = await freshPage(id);
      expect(page.prefs.readNotificationsPref()).toBe(false);
    }
    expect(notificationKeys()).toEqual([]);
  });
});
