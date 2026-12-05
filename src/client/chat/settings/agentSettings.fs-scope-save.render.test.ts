// @vitest-environment happy-dom
/**
 * 2.1.118 (M05, atomized `ac-zakres-fs-jest-resume-immutable-projek`) — saving the agent's
 * file scope in Settings (M26) shows no warning about the conversations whose resumption
 * it will block: no confirmation step before the write, no look-up of the threads with a
 * session, no warning toast after it. The `#agent` card is rendered through the real
 * `SettingsCardFrame`, assembled the way `/settings` assembles it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import { UI_EVENTS, type ToastRequest } from '../../ui/events.js';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ invalidate: () => Promise.resolve() }),
}));

import { settingsCards } from '../../components/settings/SettingsPage.js';
import { SettingsCardFrame } from '../../components/settings/SettingsCardFrame.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONFIG = {
  name: 'demo',
  description: null,
  roots: [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }],
  writingStyle: null,
  writingStyleUnavailable: null,
  language: null,
  onboarding: { completed: true },
  agent: {
    claudeUsePreset: false,
    conversationalLanguage: null,
    allowedPaths: [],
    disallowedPaths: [],
    // Off, so the two path fields are on screen.
    disableDirectFilesystemAccess: false,
    pathScopeStrength: 'none',
  },
  $schemaVersion: 4,
  configHash: 'h',
} as unknown as ConfigResponse;

let host: HTMLDivElement;
let root: Root;
let requests: { url: string; method: string; body: unknown }[];
let toasts: ToastRequest[];
const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);
/** The app's own confirmation and modal bus (`confirmDestructive`, `openModal`): every request opened on it. */
let uiOpened: string[];
const onConfirm = () => uiOpened.push(UI_EVENTS.CONFIRM);
const onModal = () => uiOpened.push(UI_EVENTS.MODAL);

beforeEach(() => {
  requests = [];
  toasts = [];
  uiOpened = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      requests.push({ url: String(input), method, body });
      const patched = body as { agent?: Record<string, unknown> } | undefined;
      const answer = method === 'PATCH' ? { ...CONFIG, agent: { ...CONFIG.agent, ...(patched?.agent ?? {}) } } : {};
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  window.addEventListener(UI_EVENTS.CONFIRM, onConfirm);
  window.addEventListener(UI_EVENTS.MODAL, onModal);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener(UI_EVENTS.TOAST, onToast);
  window.removeEventListener(UI_EVENTS.CONFIRM, onConfirm);
  window.removeEventListener(UI_EVENTS.MODAL, onModal);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function flush() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

/** Sets a controlled field the way React listens for it (native setter + `input` event). */
async function type(el: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Settings #agent — saving the file scope (M26 → M05)', () => {
  it.each([
    ['allowedPaths', '/absolute/path/to/extra/dir'],
    ['disallowedPaths', '/absolute/path/to/exclude'],
  ] as const)(
    '[ac:ac-zakres-fs-jest-resume-immutable-projek-5] saving agent.%s shows no warning about the threads whose resumption it blocks',
    async (field, placeholderStart) => {
      // happy-dom has no `window.confirm`: stub the browser's windows, as the other render tests do.
      const confirmSpy = vi.fn(() => false);
      const alertSpy = vi.fn();
      vi.stubGlobal('confirm', confirmSpy);
      vi.stubGlobal('alert', alertSpy);
      const card = settingsCards('project').find((c) => c.decl.anchor === 'agent');
      expect(card, 'the #agent card exists').toBeDefined();
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      qc.setQueryData(['config'], CONFIG);
      await act(async () => {
        root.render(createElement(QueryClientProvider, { client: qc }, createElement(SettingsCardFrame, { card: card!, config: CONFIG })));
      });
      await flush();
      requests = [];

      const textarea = [...host.querySelectorAll('textarea')].find((t) => (t.placeholder ?? '').startsWith(placeholderStart));
      expect(textarea, `the ${field} field is on screen`).toBeDefined();
      await type(textarea!, '/opt/new-scope');

      // Nothing is shown before the save: no dialog, no confirmation, no thread look-up.
      expect(document.querySelector('dialog, [role="dialog"], [role="alertdialog"]')).toBeNull();

      const save = host.querySelector<HTMLButtonElement>('[data-testid="settings-save-agent"]');
      expect(save?.disabled).toBe(false);
      await act(async () => {
        save!.click();
      });
      await flush();

      // The click writes straight away: one write, the PATCH of the config with the field.
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(alertSpy).not.toHaveBeenCalled();
      expect(uiOpened, 'no in-app confirmation or modal was requested').toEqual([]);
      const writes = requests.filter((r) => r.method !== 'GET');
      expect(writes).toHaveLength(1);
      expect(writes[0]!.method).toBe('PATCH');
      expect(writes[0]!.url.endsWith('/config')).toBe(true);
      expect((writes[0]!.body as { agent: Record<string, unknown> }).agent[field]).toEqual(['/opt/new-scope']);
      expect(requests.some((r) => r.url.includes('/threads'))).toBe(false);
      // No warning — neither a warning toast nor a dialog naming the blocked threads.
      expect(toasts.filter((t) => t.variant === 'warning')).toEqual([]);
      expect(toasts.map((t) => t.variant)).toEqual(['success']);
      expect(document.querySelector('dialog, [role="dialog"], [role="alertdialog"]')).toBeNull();
    },
  );
});
