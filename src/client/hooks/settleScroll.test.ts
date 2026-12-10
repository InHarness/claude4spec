// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settleScrollTo } from './settleScroll.js';

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  observed: Element[] = [];
  disconnect = vi.fn(() => {
    this.observed = [];
  });

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(el: Element) {
    this.observed.push(el);
  }

  unobserve() {}

  /** Simulate a layout change reported by the browser. */
  fire() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

function lastObserver(): FakeResizeObserver {
  const ro = FakeResizeObserver.instances.at(-1);
  if (!ro) throw new Error('no ResizeObserver created');
  return ro;
}

describe('settleScrollTo', () => {
  let scroller: HTMLDivElement;
  let observed: HTMLDivElement;
  let target: HTMLHeadingElement;
  let scrollIntoView: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    FakeResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    scroller = document.createElement('div');
    scroller.className = 'nice-scroll';
    observed = document.createElement('div');
    target = document.createElement('h2');
    observed.appendChild(target);
    scroller.appendChild(observed);
    document.body.appendChild(scroller);

    scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView as unknown as HTMLElement['scrollIntoView'];
  });

  afterEach(() => {
    scroller.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('scrolls immediately with behavior auto', () => {
    settleScrollTo(target, { block: 'start', observe: observed });

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });
    expect(lastObserver().observed).toEqual([observed]);
  });

  it('re-aligns on a ResizeObserver callback, coalesced into one animation frame', () => {
    settleScrollTo(target, { block: 'center', observe: observed });
    const ro = lastObserver();

    ro.fire();
    ro.fire();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    vi.advanceTimersToNextFrame();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'auto', block: 'center' });
  });

  it('disconnects after quietMs without resizes and ignores later callbacks', () => {
    settleScrollTo(target, { block: 'start', observe: observed, quietMs: 500 });
    const ro = lastObserver();

    vi.advanceTimersByTime(300);
    ro.fire();
    vi.advanceTimersToNextFrame();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    // the resize reset the quiet countdown: 300 ms after it, still observing
    vi.advanceTimersByTime(300);
    expect(ro.disconnect).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    expect(ro.disconnect).toHaveBeenCalledTimes(1);

    ro.fire();
    vi.advanceTimersByTime(100);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it('stops at maxMs even while the layout keeps changing', () => {
    settleScrollTo(target, { block: 'start', observe: observed, quietMs: 500, maxMs: 4000 });
    const ro = lastObserver();

    for (let elapsed = 0; elapsed < 4000; elapsed += 100) {
      ro.fire();
      vi.advanceTimersByTime(100);
    }
    expect(ro.disconnect).toHaveBeenCalledTimes(1);
    const calls = scrollIntoView.mock.calls.length;
    expect(calls).toBeGreaterThan(1);

    ro.fire();
    vi.advanceTimersByTime(100);
    expect(scrollIntoView).toHaveBeenCalledTimes(calls);
  });

  it('stops correcting after a wheel event on the scroller', () => {
    settleScrollTo(target, { block: 'start', observe: observed });
    const ro = lastObserver();

    scroller.dispatchEvent(new Event('wheel'));
    expect(ro.disconnect).toHaveBeenCalledTimes(1);

    ro.fire();
    vi.advanceTimersByTime(100);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('cancel() is idempotent', () => {
    const cancel = settleScrollTo(target, { block: 'start', observe: observed });
    const ro = lastObserver();
    const removeSpy = vi.spyOn(scroller, 'removeEventListener');

    cancel();
    cancel();
    expect(ro.disconnect).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledTimes(4);

    ro.fire();
    vi.advanceTimersByTime(5000);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(ro.disconnect).toHaveBeenCalledTimes(1);
  });

  it('without ResizeObserver only scrolls once', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const cancel = settleScrollTo(target, { block: 'start', observe: observed });

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(FakeResizeObserver.instances).toHaveLength(0);
    expect(() => cancel()).not.toThrow();
  });
});
