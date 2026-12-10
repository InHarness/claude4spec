export interface SettleScrollOptions {
  block: 'start' | 'center';
  /** element, którego zmiany rozmiaru oznaczają przesunięcie układu — zwykle editor.view.dom */
  observe: HTMLElement;
  /** milliseconds without a resize after which the alignment is considered settled; default 500 */
  quietMs?: number;
  /** hard limit on the whole correction window, counted from the call; default 4000 */
  maxMs?: number;
}

const DEFAULT_QUIET_MS = 500;
const DEFAULT_MAX_MS = 4000;
const USER_INTENT_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/**
 * Scroll `target` into view and keep it aligned while the layout above it settles.
 *
 * XML-tag NodeViews (`<tagged_list/>`, `<single_element/>`, …) load their data after the
 * first render and grow, pushing the target down after a one-shot scroll. This helper:
 *
 * 1. scrolls at once with `behavior: 'auto'` (smooth scrolling loses its way when the
 *    layout shifts mid-animation);
 * 2. observes `opts.observe` with a `ResizeObserver` and re-aligns on every resize,
 *    coalesced into one `requestAnimationFrame`, resetting the quiet countdown;
 * 3. stops after `quietMs` without resizes or `maxMs` from the start, whichever is first;
 * 4. stops at once on user intent (`wheel`, `touchstart`, `keydown`, `pointerdown`) on the
 *    document scroller — the nearest `.nice-scroll` ancestor of `observe`, else `window`;
 * 5. without `ResizeObserver` does step 1 only.
 *
 * Returns an idempotent `cancel()` that disconnects the observer and removes every listener.
 */
export function settleScrollTo(target: HTMLElement, opts: SettleScrollOptions): () => void {
  const quietMs = opts.quietMs ?? DEFAULT_QUIET_MS;
  const maxMs = opts.maxMs ?? DEFAULT_MAX_MS;
  const align = () => target.scrollIntoView({ behavior: 'auto', block: opts.block });

  align();

  if (typeof ResizeObserver === 'undefined') return () => {};

  const scroller: HTMLElement | Window = opts.observe.closest<HTMLElement>('.nice-scroll') ?? window;
  let done = false;
  let raf = 0;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;

  const armQuiet = () => {
    if (quietTimer !== undefined) clearTimeout(quietTimer);
    quietTimer = setTimeout(cancel, quietMs);
  };

  const observer = new ResizeObserver(() => {
    if (done) return;
    armQuiet();
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!done) align();
    });
  });

  const onUserIntent = () => cancel();
  const listenerOptions: AddEventListenerOptions = { capture: true, passive: true };
  const maxTimer = setTimeout(cancel, maxMs);

  function cancel() {
    if (done) return;
    done = true;
    observer.disconnect();
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (quietTimer !== undefined) clearTimeout(quietTimer);
    clearTimeout(maxTimer);
    for (const type of USER_INTENT_EVENTS) scroller.removeEventListener(type, onUserIntent, listenerOptions);
  }

  for (const type of USER_INTENT_EVENTS) scroller.addEventListener(type, onUserIntent, listenerOptions);
  observer.observe(opts.observe);
  armQuiet();

  return cancel;
}
