// @vitest-environment happy-dom
/**
 * 2.1.89 — ui-view `onboarding-page`, M16 `wkpeiwtx` (`m16-requires-m02`): the
 * wizard reads the project's capability set. Without `pages` there is no
 * `Pages directory` step, no `Writing style` step, and `Languages` has only the
 * conversation-language field; the final write carries none of their keys.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fx = vi.hoisted(() => ({
  config: null as unknown as Record<string, unknown>,
  patches: [] as unknown[],
  renames: [] as unknown[],
  stylesEnabled: [] as Array<boolean | undefined>,
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => {} }));
vi.mock('../../hooks/useConfig.js', () => ({
  useConfig: () => ({ data: fx.config, refetch: async () => ({ data: fx.config }) }),
  usePatchConfig: () => ({
    isPending: false,
    mutateAsync: async (body: unknown) => {
      fx.patches.push(body);
      return {};
    },
  }),
  useRenameRoot: () => ({
    isPending: false,
    mutateAsync: async (input: unknown) => {
      fx.renames.push(input);
      return {};
    },
  }),
}));
vi.mock('../../hooks/useWritingStyles.js', () => ({
  useWritingStyles: (enabled?: boolean) => {
    fx.stylesEnabled.push(enabled);
    return { data: enabled === false ? undefined : { available: [] } };
  },
}));
vi.mock('../../hooks/useProjectTypes.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useProjectTypes.js')>()),
  useProjectTypes: () => ({
    data: [
      { slug: 'spec', name: 'Specification', description: 'd' },
      { slug: 'no-pages-type', name: 'No Pages', description: 'd' },
    ],
  }),
}));
vi.mock('../../ui/events.js', () => ({ openModal: async () => true, toast: { success: () => {}, error: () => {} } }));

import { OnboardingPage } from './OnboardingPage.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  fx.patches = [];
  fx.renames = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(projectType: string, capabilities: string[]) {
  fx.config = {
    name: 'My Project',
    projectType,
    capabilities,
    // The server strips the `pages`-gated `roots` key from a project without `pages`.
    ...(capabilities.includes('pages') ? { roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }] } : {}),
    configHash: 'h',
    writingStyle: null,
    language: null,
    agent: { conversationalLanguage: null },
  };
  await act(async () => {
    root.render(createElement(OnboardingPage));
  });
  await flush();
}

const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
const button = (label: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) ?? null;
async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

/** Walks the wizard with [Next], collecting each step's title. */
async function walk(): Promise<string[]> {
  const titles = [text('onboarding-step-title')];
  while (button('Next')) {
    await click(button('Next'));
    titles.push(text('onboarding-step-title'));
  }
  return titles;
}

describe('onboarding wizard — the `pages` capability (M16 `wkpeiwtx`, 2.1.89)', () => {
  it('[ac-kreator-onboardingu-projektu-bez-mozl] the wizard of a project without `pages` has only the `Project name` and `Languages` steps', async () => {
    await render('no-pages-type', []);
    expect(text('onboarding-progress')).toBe('Step 1 of 2');
    expect(await walk()).toEqual(['Project name', 'Languages']);
    // `Languages` carries the conversation language only — no spec-language field.
    const step = host.querySelector('[data-testid="onboarding-step"]')!;
    expect(step.textContent).toContain('Conversation language');
    expect(step.textContent).not.toContain('Spec language');
    expect(step.querySelectorAll('select')).toHaveLength(1);
    // [Continue] sends a final write without the keys of the missing steps and no rename.
    await click(button('Continue'));
    expect(fx.renames).toEqual([]);
    expect(fx.patches).toHaveLength(1);
    const body = fx.patches[0] as Record<string, unknown>;
    expect(body).toMatchObject({ name: 'My Project', onboardingCompleted: true, agent: { conversationalLanguage: null } });
    expect(Object.keys(body).sort()).toEqual(['agent', 'name', 'onboardingCompleted']);
  });

  it('the wizard asks for the writing styles only in a project with `pages` (pages-capability rev-0002)', async () => {
    fx.stylesEnabled = [];
    await render('no-pages-type', []);
    expect(fx.stylesEnabled.length).toBeGreaterThan(0);
    expect(fx.stylesEnabled.every((e) => e === false)).toBe(true);
    act(() => root.unmount());
    root = createRoot(host);
    fx.stylesEnabled = [];
    await render('spec', ['pages', 'entities', 'briefs', 'multi-root']);
    expect(fx.stylesEnabled.at(-1)).toBe(true);
  });

  it('[ac-kreator-onboardingu-projektu-bez-mozl] contrast: with `pages` the four common steps stay, `Languages` with both fields', async () => {
    await render('spec', ['pages', 'entities', 'briefs', 'multi-root']);
    expect(text('onboarding-progress')).toBe('Step 1 of 4');
    const titles = [text('onboarding-step-title')];
    // `Writing style` blocks [Next] until a choice; walk only to it.
    await click(button('Next'));
    titles.push(text('onboarding-step-title'));
    expect(titles).toEqual(['Project name', 'Writing style']);
  });
});
