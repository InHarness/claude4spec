/**
 * 2.1.113 — M63 L17 `Strona ustawień` (`njdhxwdm`): the `#plan-execution` card
 * in the Agent group, weight 60, with `Review` (toggle) and `Max rounds` (text)
 * over the `planExecution.*` keys, each with the same effect message; the card
 * exists only with `pages` (the module's requirement, `gwwpggbk`).
 */
import { describe, expect, it } from 'vitest';
import { assembleSettings, effectMessagesFor } from '../settings/registry.js';
import { staticSettingsContributions } from '../settings/SettingsPage.js';
import { PLAN_EXECUTION_EFFECT, PLAN_EXECUTION_SETTINGS } from './planExecutionSettings.js';
import type { ConfigResponse } from '../../lib/api.js';

const card = (caps: string[]) =>
  assembleSettings(staticSettingsContributions(), 'project', new Set(caps)).find((c) => c.decl.anchor === 'plan-execution');

describe('#plan-execution card (M63 L17 njdhxwdm, 2.1.113)', () => {
  it('[ac:ac-karta-plan-execution-stoi-w-grupie-ag] the card `Plan execution` at #plan-execution stands in the group Agent, weight 60, project scope; Review (10, toggle), Max rounds (20, text) over planExecution.*', () => {
    const c = card(['pages', 'entities'])!;
    expect(c.decl).toMatchObject({ anchor: 'plan-execution', title: 'Plan execution', group: 'Agent', weight: 60, scope: 'project' });
    expect(c.elements.map((e) => [e.label, e.weight, e.kind, e.configKey])).toEqual([
      ['Review', 10, 'toggle', ['planExecution', 'review']],
      ['Max rounds', 20, 'text', ['planExecution', 'maxRounds']],
    ]);
    for (const e of c.elements) expect(e.effectMessage, e.id).toBe('Applies to plan executions started from now on.');
    expect(PLAN_EXECUTION_EFFECT).toBe('Applies to plan executions started from now on.');
    expect(effectMessagesFor(c.elements, [['planExecution', 'review'], ['planExecution', 'maxRounds']])).toEqual([
      'Applies to plan executions started from now on.',
    ]);
  });

  it('[section:gwwpggbk] the card and its elements need pages: a project without it has neither', () => {
    expect(card(['code-root', 'code-write'])).toBeUndefined();
    expect(PLAN_EXECUTION_SETTINGS.cards![0]!.requires).toEqual(['pages']);
    for (const e of PLAN_EXECUTION_SETTINGS.elements!) expect(e.requires, e.id).toEqual(['pages']);
  });

  it('[section:njdhxwdm] Max rounds accepts a whole number from 1 to 10 only', () => {
    const decl = PLAN_EXECUTION_SETTINGS.elements!.find((e) => e.id === 'plan-execution-max-rounds')!;
    const ctx = { config: {} as ConfigResponse, draft: {} as never };
    expect(decl.validate!(2, ctx)).toBeNull();
    expect(decl.validate!(0, ctx)?.error).toBeTruthy();
    expect(decl.validate!(11, ctx)?.error).toBeTruthy();
    expect(decl.validate!(2.5, ctx)?.error).toBeTruthy();
  });
});
