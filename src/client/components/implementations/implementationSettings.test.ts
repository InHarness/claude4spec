// @vitest-environment happy-dom
/**
 * 2.1.103 — M65 L17 `Strona ustawień` (`9zd3z8sa`): the `#implementation` card
 * in the Agent group, weight 50, with `Gates` (select none/wave/unit), `Review`
 * (toggle) and `Max rounds` (text) over the `implementation.*` keys, each with
 * the same effect message; the card exists only with `code-write` (the module's
 * requirement). The generated controls render from the declaration alone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { assembleSettings, effectMessagesFor, type CardDraft, type ConfigKeyPath } from '../settings/registry.js';
import { staticSettingsContributions } from '../settings/SettingsPage.js';
import { GeneratedElement, integerOrText } from '../settings/controls.js';
import { IMPLEMENTATION_CHECKS_NOTE, IMPLEMENTATION_EFFECT, IMPLEMENTATION_SETTINGS } from './implementationSettings.js';
import type { ConfigResponse } from '../../lib/api.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (caps: string[]) =>
  assembleSettings(staticSettingsContributions(), 'project', new Set(caps)).find((c) => c.decl.anchor === 'implementation');

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('#implementation card (M65 L17 9zd3z8sa, 2.1.103)', () => {
  it('[section:9zd3z8sa] the card `Implementation` at #implementation, group Agent, weight 50, project scope; Gates (10, select none/wave/unit), Review (20, toggle), Max rounds (30, text) over implementation.*, each with the effect message', () => {
    const c = card(['code-root', 'code-write'])!;
    expect(c.decl).toMatchObject({ anchor: 'implementation', title: 'Implementation', group: 'Agent', weight: 50, scope: 'project' });
    expect(c.elements.map((e) => [e.label, e.weight, e.kind, e.configKey])).toEqual([
      ['Gates', 10, 'select', ['implementation', 'gates']],
      ['Review', 20, 'toggle', ['implementation', 'review']],
      ['Max rounds', 30, 'text', ['implementation', 'maxRounds']],
    ]);
    expect(c.elements[0]!.useOptions!()!.map((o) => o.value)).toEqual(['none', 'wave', 'unit']);
    for (const e of c.elements) expect(e.effectMessage, e.id).toBe('Applies to implementations started from now on.');
    expect(IMPLEMENTATION_EFFECT).toBe('Applies to implementations started from now on.');
    // one message after a save that changed all three keys
    expect(
      effectMessagesFor(c.elements, [['implementation', 'gates'], ['implementation', 'review'], ['implementation', 'maxRounds']]),
    ).toEqual(['Applies to implementations started from now on.']);
  });

  it('[section:9zd3z8sa] the card carries the note on implementation.checks, which has no element: checks are edited in the config file only', () => {
    const c = card(['code-root', 'code-write'])!;
    expect(c.decl.description).toBe(
      'Checks run after each build are configured in .claude4spec/config.json (implementation.checks).',
    );
    expect(IMPLEMENTATION_CHECKS_NOTE).toBe(c.decl.description);
    expect(c.elements.some((e) => (e.configKey ?? []).join('.') === 'implementation.checks')).toBe(false);
  });

  it('[section:9zd3z8sa] the card and its elements need code-write: a project without it has neither', () => {
    expect(card(['code-root'])).toBeUndefined();
    expect(card(['pages', 'entities', 'briefs'])).toBeUndefined();
    expect(IMPLEMENTATION_SETTINGS.cards![0]!.requires).toEqual(['code-write']);
    for (const e of IMPLEMENTATION_SETTINGS.elements!) expect(e.requires, e.id).toEqual(['code-write']);
  });

  it('[section:9zd3z8sa] Max rounds shows the integer, saves a whole number typed in as a number, and refuses one outside 1..10', async () => {
    const decl = IMPLEMENTATION_SETTINGS.elements!.find((e) => e.id === 'implementation-max-rounds')!;
    const sets: unknown[] = [];
    const draft: CardDraft = {
      get: (_k: ConfigKeyPath) => 3,
      set: (_k, v) => sets.push(v),
      error: () => null,
      setLiveError: () => {},
      isDirty: () => false,
      saving: false,
      setBusy: () => {},
    };
    const config = { implementation: { gates: 'none', review: true, maxRounds: 3 } } as unknown as ConfigResponse;
    await act(async () => {
      root.render(createElement(GeneratedElement, { decl, config, draft }));
    });
    const input = host.querySelector('input[type="text"]') as HTMLInputElement;
    expect(input.value).toBe('3');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '7');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(sets).toEqual([7]);
    expect(integerOrText('abc')).toBe('abc');
    const ctx = { config, draft };
    expect(decl.validate!(7, ctx)).toBeNull();
    expect(decl.validate!(0, ctx)?.error).toBeTruthy();
    expect(decl.validate!(11, ctx)?.error).toBeTruthy();
    expect(decl.validate!('abc', ctx)?.error).toBeTruthy();
  });
});
