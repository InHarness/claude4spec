/**
 * 2.1.176 — M10 `85oghrzh` (the carrier-thread rule), `sr593wes` / `xb00jvp3`
 * (the capability `plans`): the value of a plan's carrier thread is the row with
 * `Wejście: domyślny` whose `Wątek` carries `chat_thread.plan_path` — `chat` in
 * every host type with `plans` — and without `plans` no turn has the plan tools
 * (2.2.8: the Capability Model refuses their cell, M44 `7q3ny9bb`).
 */
import { describe, expect, it } from 'vitest';
import { hostProjectTypeRegistry, typeItemsOf } from '../../project-types/registry.js';
import { projectCapabilitySet } from '../../project-types/capabilities.js';
import { registerCoreOperations } from '../../operations/core-operations.js';
import { turnOperationPresent } from '../turn-mcp-servers.js';
import { CONTEXT_TYPE_ROWS, planCarrierContextType, planCarrierRowOf, validateContextTypeRegistry } from './registry.js';
import type { ContextTypeRow } from './row.js';

const capsOf = (slug: string) => {
  const entry = hostProjectTypeRegistry().list().find((e) => e.slug === slug);
  if (!entry) throw new Error(`no host project type '${slug}'`);
  return projectCapabilitySet(typeItemsOf(entry));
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
    expect(() => validateContextTypeRegistry([{ slug: 'x', capabilities: { subjects: ['pages', 'plans'], switches: [] } }], [bare])).toThrow(/plans/);
    expect(() => validateContextTypeRegistry([{ slug: 'x', capabilities: { subjects: ['pages'], switches: [] } }], [bare])).not.toThrow();
  });
});

describe('M10 `xb00jvp3` — plan-tools follows `plans` (2.1.176)', () => {
  it('[ac:ac-w-projekcie-bez-mozliwosci-plans-serw] without `plans` no plan tool is in any turn, even with `pages` — the server, left with no tool, is not mounted', () => {
    registerCoreOperations();
    const chat = CONTEXT_TYPE_ROWS.find((r) => r.value === 'chat')!;
    const present = (capabilities: ReadonlySet<string>) =>
      turnOperationPresent(chat, { parentThreadId: null, capabilities }, 'update_plan');
    expect(present(projectCapabilitySet(['pages', 'entities']))).toBe(false);
    expect(present(projectCapabilitySet(['sources', 'briefs', 'commands']))).toBe(false);
    expect(present(projectCapabilitySet(['pages', 'plans']))).toBe(true);
    for (const entry of hostProjectTypeRegistry().list()) {
      const caps = projectCapabilitySet(typeItemsOf(entry));
      expect(present(caps), entry.slug).toBe(caps.has('plans'));
    }
  });
});
