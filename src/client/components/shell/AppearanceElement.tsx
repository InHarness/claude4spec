import { useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type Theme } from '../../state/tweaks.js';
import { readNotificationsPref, writeNotificationsPref } from '../../lib/thread-notifications.js';
import { EFFECT, type SettingsContribution } from '../settings/registry.js';

const OPTIONS: Array<{ value: Theme; label: string; Icon: typeof Sun; description: string }> = [
  { value: 'light', label: 'Light', Icon: Sun, description: 'Always light' },
  { value: 'dark', label: 'Dark', Icon: Moon, description: 'Always dark' },
  { value: 'system', label: 'System', Icon: Monitor, description: 'Follow OS preference' },
];

/**
 * 0.2.113 — the app shell's card. The theme lives OUTSIDE `config.json` — in
 * `themeStore` and localStorage (global, not per project) — so the card has no
 * [Save]: a choice applies at once, through `setTheme`.
 *
 * 2.1.58 (M50 `6tn2yf92`): scope `workspace` — the card stands on the workspace
 * settings page. The theme stays global for the browser, independent of the
 * project and of the workspace; the scope only says which page shows the card.
 */
export const APPEARANCE_SETTINGS: SettingsContribution = {
  cards: [
    { anchor: 'appearance', title: 'Appearance', group: 'Account', weight: 20, owner: 'app-shell', scope: 'workspace' },
  ],
  elements: [
    { id: 'theme', card: 'appearance', weight: 10, kind: 'custom', owner: 'app-shell', component: AppearanceElement },
    { id: 'notifications', card: 'appearance', weight: 20, kind: 'custom', owner: 'app-shell', component: NotificationsElement },
  ],
};

/**
 * M26 §7 — Appearance section. Three-state preference: light / dark / system.
 * `system` subscribes to `prefers-color-scheme` so the UI tracks OS-level
 * changes without a page reload. Persisted in localStorage as
 * `c4s:settings:theme` (envelope `{v:1, data}`). The anti-FOUC inline script
 * in `index.html` mirrors this resolution before React mounts.
 */
function AppearanceElement() {
  const { theme, setTheme, effectiveTheme } = useTheme();

  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        {OPTIONS.map(({ value, label, Icon, description }) => {
          const selected = theme === value;
          return (
            <button
              key={value}
              type="button"
              onClick={() => setTheme(value)}
              aria-pressed={selected}
              className="flex flex-col items-start gap-1.5 rounded-md px-3 py-2.5 text-left"
              style={{
                background: selected ? 'var(--c-accent-soft)' : 'var(--c-bg)',
                border: `1px solid ${selected ? 'var(--c-accent)' : 'var(--c-hair)'}`,
                color: 'var(--c-ink)',
              }}
            >
              <span className="flex items-center gap-1.5 text-[13px] font-medium">
                <Icon size={14} />
                {label}
              </span>
              <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
                {description}
              </span>
            </button>
          );
        })}
      </div>
      <span className="block mt-2 text-[11px]" style={{ color: 'var(--c-subtle)' }}>
        Currently rendering {effectiveTheme}. {EFFECT.immediate}
      </span>
    </>
  );
}

type NotificationAvailability = 'available' | 'blocked' | 'insecure';

/**
 * M50 `40q8acam` — no secure context (or no Notification API) is the
 * unavailable state and wins over a blocked permission.
 */
function notificationAvailability(): NotificationAvailability {
  if (typeof window === 'undefined' || !window.isSecureContext || typeof Notification === 'undefined') {
    return 'insecure';
  }
  return Notification.permission === 'denied' ? 'blocked' : 'available';
}

function notificationsOn(): boolean {
  return (
    readNotificationsPref() && typeof Notification !== 'undefined' && Notification.permission === 'granted'
  );
}

/**
 * M50 `40q8acam` — Notifications in `#appearance`: a switch, off by default (no
 * key). Stored outside the file in `c4s:settings:notifications` (`{v:1, data}`,
 * no store field), read by `notifyThreadAttention` at each event. Turning it on
 * asks the browser for permission and stores `true` only when granted; turning
 * it off stores `false` at once. The element takes no part in the card's
 * common save and calls no route.
 */
function NotificationsElement() {
  const [on, setOn] = useState<boolean>(notificationsOn);
  const [availability, setAvailability] = useState<NotificationAvailability>(notificationAvailability);
  const [asking, setAsking] = useState(false);
  const disabled = availability !== 'available' || asking;

  const toggle = async (next: boolean) => {
    if (!next) {
      writeNotificationsPref(false);
      setOn(false);
      return;
    }
    if (typeof Notification === 'undefined') return;
    setAsking(true);
    let permission: NotificationPermission | null = null;
    try {
      // Turning it on always asks the browser; only a granted permission stores `true`.
      permission = await Notification.requestPermission();
      if (permission === 'granted') {
        writeNotificationsPref(true);
        setOn(true);
      } else {
        setOn(false);
      }
    } catch {
      setOn(false);
    } finally {
      setAsking(false);
      // A refusal in the prompt leaves the element blocked in the browser.
      setAvailability(permission === 'denied' ? 'blocked' : notificationAvailability());
    }
  };

  return (
    <>
      <label className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--c-ink)' }}>
        <input
          type="checkbox"
          role="switch"
          aria-label="Notifications"
          checked={on && availability === 'available'}
          disabled={disabled}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <span className="font-medium">Notifications</span>
        {availability === 'blocked' && (
          <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
            Notifications are blocked in your browser settings.
          </span>
        )}
        {availability === 'insecure' && (
          <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
            Notifications need HTTPS or localhost.
          </span>
        )}
      </label>
      <span className="block mt-2 text-[11px]" style={{ color: 'var(--c-subtle)' }}>
        System notifications when a conversation needs your attention. {EFFECT.immediate}
      </span>
    </>
  );
}
