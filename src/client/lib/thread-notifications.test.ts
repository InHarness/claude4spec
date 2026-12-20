// @vitest-environment happy-dom
/**
 * M50 (`n06k1lnp` „Powiadomienia systemowe”, Treść): the title of the system
 * notification for `thread:attention` is the thread title — the `title` field
 * of the event — and nothing else (not the project name, not the artifact).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOTIFICATIONS_PREF_KEY,
  notifyThreadAttention,
  resetHandledThreadAttention,
  threadAttentionBody,
  type ThreadAttentionEvent,
} from './thread-notifications.js';

const constructed: Array<{ title: string; options?: NotificationOptions }> = [];
class FakeNotification {
  static permission: NotificationPermission = 'granted';
  constructor(
    public title: string,
    public options?: NotificationOptions,
  ) {
    constructed.push({ title, options });
  }
}

const base: ThreadAttentionEvent = {
  kind: 'thread:attention',
  projectId: 'proj-a',
  projectName: 'Project A',
  threadId: 't-1',
  title: 'Fix the login flow',
  awaitingInput: false,
  settledAt: '2026-12-20T10:00:00.000Z',
  planPath: 'plans/login.md',
  briefPath: null,
  patchPath: null,
};

beforeEach(() => {
  constructed.length = 0;
  resetHandledThreadAttention();
  FakeNotification.permission = 'granted';
  window.localStorage.clear();
  window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, JSON.stringify({ v: 1, data: true }));
  vi.stubGlobal('Notification', FakeNotification);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('thread:attention notification title', () => {
  it('[ac:ac-tytulem-powiadomienia-systemowego-jes] the Notification title equals event.title (the thread title)', () => {
    const titles = ['Fix the login flow', 'Zażółć gęślą jaźń — wątek', 'Project A'];
    titles.forEach((title, i) => {
      const event = {
        ...base,
        title,
        settledAt: `2026-12-20T10:0${i}:00.000Z`,
        awaitingInput: i % 2 === 0,
      };
      const shown = notifyThreadAttention(event) as unknown as FakeNotification | null;
      expect(shown).not.toBeNull();
      expect(shown?.title).toBe(event.title);
    });

    expect(constructed.map((c) => c.title)).toEqual(titles);
    // The title is the thread title alone: the project name and the artifact
    // line go to the body, not to the title.
    for (const c of constructed) {
      expect(c.options?.body?.split('\n')[0]).toBe('Project A');
      expect(c.options?.body).toContain('Plan: login.md');
    }
  });
});

/**
 * M50 (`n06k1lnp`, Treść): the body opens with the project name of the event
 * and carries no turn status word — the settle speaks of a moment, not of an
 * outcome.
 */
const TURN_STATUS_WORDS =
  /\b(done|completed?|finished|succeeded|success|failed|failure|error(ed)?|interrupted|cancell?ed|aborted|stopped|timed out|running|idle)\b/i;

describe('thread:attention notification body', () => {
  it('[ac:ac-tresc-powiadomienia-systemowego-niesi] the first body line is the project name and the body carries no turn status', () => {
    const variants: ThreadAttentionEvent[] = [
      { ...base, projectName: 'Project A' },
      { ...base, projectName: 'Spec — Zażółć', awaitingInput: true },
      { ...base, projectName: 'bare', planPath: null, briefPath: null, patchPath: null },
      {
        ...base,
        projectName: 'With patch',
        planPath: null,
        briefPath: null,
        patchPath: 'patches/fix.md',
        awaitingInput: true,
      },
    ];
    variants.forEach((variant, i) => {
      const event = { ...variant, settledAt: `2026-12-20T11:0${i}:00.000Z` };
      const shown = notifyThreadAttention(event) as unknown as FakeNotification | null;
      expect(shown).not.toBeNull();
      const body = shown?.options?.body ?? '';
      expect(body.split('\n')[0]).toBe(event.projectName);
      expect(body).not.toMatch(TURN_STATUS_WORDS);
      // Every line after the project name is an artifact line or the
      // question line — nothing that speaks of the turn's outcome.
      for (const line of body.split('\n').slice(1)) {
        expect(line).toMatch(/^(Plan|Brief|Patch): .+$|^Needs your answer$/);
      }
    });

    expect(threadAttentionBody({ ...base, projectName: 'Solo', planPath: null })).toBe('Solo');
  });
});

/**
 * M50 (`n06k1lnp`, Treść): the second body line is `Plan: <file name>`,
 * `Brief: <file name>` or `Patch: <file name>` — the file name of the pinned
 * artifact's path — and it is omitted when the thread has no pins.
 */
describe('thread:attention notification artifact line', () => {
  const unpinned: ThreadAttentionEvent = {
    ...base,
    planPath: null,
    briefPath: null,
    patchPath: null,
  };

  it('[ac:ac-linia-artefaktu-pojawia-sie-w-powiado] the artifact line carries the pin`s file name and is absent without pins', () => {
    expect(threadAttentionBody({ ...unpinned, planPath: 'plans/x/foo.md' })).toBe(
      'Project A\nPlan: foo.md',
    );
    expect(threadAttentionBody({ ...unpinned, briefPath: 'briefs/y/bar.md' })).toBe(
      'Project A\nBrief: bar.md',
    );
    expect(threadAttentionBody({ ...unpinned, patchPath: 'patches/z/baz.md' })).toBe(
      'Project A\nPatch: baz.md',
    );
    // A path without a directory is its own file name.
    expect(threadAttentionBody({ ...unpinned, planPath: 'top.md' })).toBe('Project A\nPlan: top.md');

    // No pins: no artifact line at all, also next to the question line.
    expect(threadAttentionBody(unpinned)).toBe('Project A');
    expect(threadAttentionBody({ ...unpinned, awaitingInput: true })).toBe(
      'Project A\nNeeds your answer',
    );

    // The artifact line sits between the project name and the question line.
    expect(
      threadAttentionBody({ ...unpinned, briefPath: 'briefs/b.md', awaitingInput: true }),
    ).toBe('Project A\nBrief: b.md\nNeeds your answer');

    // The shown Notification carries the same body.
    const shown = notifyThreadAttention({
      ...unpinned,
      patchPath: 'patches/q/fix.md',
      settledAt: '2026-12-20T12:00:00.000Z',
    }) as unknown as FakeNotification | null;
    expect(shown?.options?.body).toBe('Project A\nPatch: fix.md');
    const bare = notifyThreadAttention({
      ...unpinned,
      settledAt: '2026-12-20T12:01:00.000Z',
    }) as unknown as FakeNotification | null;
    expect(bare?.options?.body).toBe('Project A');
  });
});

/**
 * M50 (`n06k1lnp`, Treść): the last body line is `Needs your answer` when an
 * agent question awaits an answer (`awaitingInput: true`), after the artifact
 * line when there is one; without a waiting question the text is absent.
 */
describe('thread:attention notification question line', () => {
  const unpinned: ThreadAttentionEvent = {
    ...base,
    planPath: null,
    briefPath: null,
    patchPath: null,
  };

  it('[ac:ac-tekst-needs-your-answer-pojawia-sie-w] `Needs your answer` is the last body line only when awaitingInput is true', () => {
    const pinVariants: Array<Partial<ThreadAttentionEvent>> = [
      {},
      { planPath: 'plans/a/plan.md' },
      { briefPath: 'briefs/brief.md' },
      { patchPath: 'patches/p/patch.md' },
    ];

    pinVariants.forEach((pins, i) => {
      const waiting = { ...unpinned, ...pins, awaitingInput: true };
      const waitingLines = threadAttentionBody(waiting).split('\n');
      expect(waitingLines[waitingLines.length - 1]).toBe('Needs your answer');
      expect(waitingLines.filter((l) => l === 'Needs your answer')).toHaveLength(1);
      // The question line follows the artifact line when the thread has pins.
      const hasPin = Object.keys(pins).length > 0;
      expect(waitingLines).toHaveLength(hasPin ? 3 : 2);
      if (hasPin) expect(waitingLines[1]).toMatch(/^(Plan|Brief|Patch): .+$/);

      const idle = { ...unpinned, ...pins, awaitingInput: false };
      const idleBody = threadAttentionBody(idle);
      expect(idleBody).not.toContain('Needs your answer');
      expect(idleBody.split('\n')).toHaveLength(hasPin ? 2 : 1);

      // The shown Notification carries the same rule.
      const shownWaiting = notifyThreadAttention({
        ...waiting,
        settledAt: `2026-12-20T13:0${i}:00.000Z`,
      }) as unknown as FakeNotification | null;
      expect(shownWaiting?.options?.body?.endsWith('\nNeeds your answer')).toBe(true);
      const shownIdle = notifyThreadAttention({
        ...idle,
        settledAt: `2026-12-20T14:0${i}:00.000Z`,
      }) as unknown as FakeNotification | null;
      expect(shownIdle?.options?.body).not.toContain('Needs your answer');
    });

    expect(threadAttentionBody({ ...base, awaitingInput: true })).toBe(
      'Project A\nPlan: login.md\nNeeds your answer',
    );
    expect(threadAttentionBody({ ...base, awaitingInput: false })).toBe('Project A\nPlan: login.md');
  });
});
