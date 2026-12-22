/**
 * M50 `8aa780te` („Ekran dotykowy” → „Wysłanie”): a send action from a text
 * field hides the on-screen keyboard when it is up, and focus stays in the
 * region the message was sent from. Without an on-screen keyboard (a desktop,
 * a tablet with a hardware keyboard) the field keeps its focus.
 *
 * A touch screen is a device without hover — the same `(hover: none)` query
 * the stylesheet keys the touch rules on. The keyboard is up when such a
 * device has the focus in the text field; that is what this helper observes.
 */
export const TOUCH_SCREEN_QUERY = '(hover: none)';

export function isTouchScreen(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(TOUCH_SCREEN_QUERY).matches;
}

/**
 * Call after a successful send / enqueue from `field` (the text field itself
 * or the element that wraps it). On a touch screen with the focus in the field
 * the focus moves to `region` (made programmatically focusable when it is
 * not), which takes the keyboard down while keeping the focus inside the
 * region rather than on `document.body`. Anywhere else it does nothing.
 */
export function releaseKeyboardAfterSend(field: Element | null, region: HTMLElement | null): void {
  if (!field || typeof document === 'undefined' || !isTouchScreen()) return;
  const active = document.activeElement;
  if (!active || (active !== field && !field.contains(active))) return;
  if (region && region !== active) {
    if (!region.hasAttribute('tabindex')) region.setAttribute('tabindex', '-1');
    region.focus({ preventScroll: true });
  }
  if (document.activeElement === active && active instanceof HTMLElement) active.blur();
}
