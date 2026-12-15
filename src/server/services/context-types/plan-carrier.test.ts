/**
 * 2.1.176 — M10 `85oghrzh` (the carrier-thread rule), `sr593wes` / `xb00jvp3`
 * (the capability `plans`): the value of a plan's carrier thread is the row with
 * `Wejście: domyślny` whose `Wątek` carries `chat_thread.plan_path` — `chat` in
 * every host type with `plans` — and without `plans` no turn mounts `plan-tools`.
 */
import { describe, expect, it } from 'vitest';
import { hostProjectTypeRegistry } from '../../project-types/registry.js';
import { projectCapabilitySet } from '../../project-types/capabilities.js';
import { planToolsMountCondition } from '../../mcp/plan-tools.js';
import { CONTEXT_TYPE_ROWS, planCarrierContextType, planCarrierRowOf, validateContextTypeRegistry } from './registry.js';
import type { ContextTypeRow } from './row.js';

const capsOf = (slug: string) => {
  const entry = hostProjectTypeRegistry().list().find((e) => e.slug === slug);
  if (!entry) throw new Error(`no host project type '${slug}'`);
  return projectCapabilitySet(entry.capabilities);
};

describe('M10 `85oghrzh` — the plan carrier thread value (2.1.176)', () => {
  it('[ac:ac-create-plan-w-projekcie-typu-spec-zak] in a Specification project the carrier value is `chat`', () => {
    expect(capsOf('spec').has('plans')).toBe(true);
    expect(planCarrierContextType(capsOf('spec'))).toBe('chat');
  });

  it('[ac:ac-create-plan-w-projekcie-typu-skill-za] in a Skill project the carrier value is `chat`', () => {
    expect(capsOf('skill').has('plans')).toBe(true);
    expect(planCarrierContextType(capsOf('skill'))).toBe('chat');
  });

  it('[ac:ac-create-plan-w-projekcie-typu-writing] in a Writing Style project the carrier value is `chat`', () => {
    expect(capsOf('writing-style').has('plans')).toBe(true);
    expect(planCarrierContextType(capsOf('writing-style'))).toBe('chat');
  });

  it('the rule reads the row fields: `Wejście: domyślny` AND `Wątek` = plan_path; a default row without plan_path is no carrier', () => {
    const chat = CONTEXT_TYPE_ROWS.find((r) => r.value === 'chat')!;
    expect(planCarrierRowOf([chat])?.value).toBe('chat');
    const noPlan: ContextTypeRow = { ...chat, value: 'other' as never, threadArtifact: null, threadAnchoring: null } as ContextTypeRow;
    expect(planCarrierRowOf([noPlan])).toBeNull();
    const notDefault: ContextTypeRow = { ...chat, value: 'other' as never, entry: ['new-thread'] } as ContextTypeRow;
    expect(planCarrierRowOf([notDefault])).toBeNull();
  });

  it('„Gwarancja”: every host type with `plans` passes the start check; a type with `plans` whose default row carries no plan_path is refused', () => {
    expect(() => validateContextTypeRegistry(hostProjectTypeRegistry().list())).not.toThrow();
    const chat = CONTEXT_TYPE_ROWS.find((r) => r.value === 'chat')!;
    const bare = { ...chat, threadArtifact: null, threadAnchoring: null } as ContextTypeRow;
    expect(() => validateContextTypeRegistry([{ slug: 'x', capabilities: ['pages', 'plans'] }], [bare])).toThrow(/plans/);
    expect(() => validateContextTypeRegistry([{ slug: 'x', capabilities: ['pages'] }], [bare])).not.toThrow();
  });
});

describe('M10 `xb00jvp3` — plan-tools follows `plans` (2.1.176)', () => {
  it('[ac:ac-w-projekcie-bez-mozliwosci-plans-serw] without `plans` the server is not mounted in any turn, even with `pages`', () => {
    expect(planToolsMountCondition({ capabilities: projectCapabilitySet(['pages', 'entities']) })).toBe(false);
    expect(planToolsMountCondition({ capabilities: projectCapabilitySet(['code-root', 'code-write', 'briefs']) })).toBe(false);
    expect(planToolsMountCondition({ capabilities: projectCapabilitySet(['pages', 'plans']) })).toBe(true);
    for (const entry of hostProjectTypeRegistry().list()) {
      const caps = projectCapabilitySet(entry.capabilities);
      expect(planToolsMountCondition({ capabilities: caps }), entry.slug).toBe(caps.has('plans'));
    }
  });
});
