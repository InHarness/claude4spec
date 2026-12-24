import { describe, expect, it } from 'vitest';
import type { ProjectPluginHost } from '../../../src/server/core/plugin-host/types.js';
import { KNOWN_CONTEXT_TYPES, subagentsFor } from '../../../src/server/services/chat-context.js';
import {
  DEFAULT_SUBAGENT_TURNS,
  NON_DELEGABLE_TOOLS,
  resolvePluginSubagents,
} from '../../../src/server/services/plugin-subagents.js';
import { turnToolCell } from '../../../src/server/operations/profile-gate.js';
import { manifest as acPlugin } from '../src/manifest.js';
import { acAuditSubagent as sub } from '../src/subagents/ac-audit.js';

/**
 * 0.2.58 — the envelope's second slot.
 *
 * What is asserted here is the ENVELOPE's half of the contract: that exactly one
 * subagent rides along, that it reaches only `chat` turns, and that every tool it
 * names survives the host sanitizer. What the auditor actually REPORTS is a model's
 * judgement over prose and is not assertable in vitest — those criteria carry
 * skiplist entries instead.
 */

/** A host whose active plugins contribute the given subagents; the entity half is inert here. */
const hostWith = (contributions: typeof acPlugin.contributes.subagents) =>
  ({
    listEntities: () => [],
    listContributions: (slot: string) =>
      slot === 'subagents'
        ? (contributions ?? []).map((contribution) => ({ plugin: acPlugin.name, contribution }))
        : [],
  }) as unknown as ProjectPluginHost;

describe('c4s-plugin-ac — the ac-audit subagent it contributes', () => {
  it('[ac:ac-koperta-c4s-plugin-ac-wnosi-dokladnie] contributes exactly one subagent, named ac-audit', () => {
    // The envelope gained a second SLOT, not a second subagent. One definition is the
    // whole of `contributes.subagents`, and its name is the routing address.
    expect(acPlugin.contributes.subagents).toHaveLength(1);
    expect(acPlugin.contributes.subagents?.[0]).toBe(sub);
    expect(sub.name).toBe('ac-audit');
    // Registration has to be the manifest path: `registerEntityModule` knows the
    // entity slot alone, so a subagent registered that way would never exist.
    expect(acPlugin.contributes.entities?.map((e) => e.type)).toEqual(['ac']);
  });

  it('[ac:ac-subagentsfor-chat-zwraca-ac-audit-tur] subagentsFor(chat) returns ac-audit', () => {
    expect(subagentsFor({ pluginHost: hostWith([sub]) }, 'chat').map((s) => s.name)).toContain('ac-audit');
  });

  it('[ac:ac-subagentsfor-dla-wartosci-innej-niz-c] subagentsFor for a value other than chat does not return ac-audit', () => {
    // Every row of the registry but `chat` — not a hand-written list of values. An
    // auditor elsewhere costs a whole delegated turn to answer a question nobody asked.
    const others = KNOWN_CONTEXT_TYPES.filter((ct) => ct !== 'chat');
    expect(others.length).toBeGreaterThan(0);
    for (const ct of others) {
      expect(subagentsFor({ pluginHost: hostWith([sub]) }, ct).map((s) => s.name), ct).not.toContain('ac-audit');
    }
  });

  it('[ac:ac-tools-subagenta-ac-audit-po-sanitizac] keeps its five reads through the sanitizer and holds nothing mutating', () => {
    // Passing the REAL contribution through the REAL resolver is the point: a hand-read
    // of the array would not prove the sanitizer agrees with it.
    const [def] = resolvePluginSubagents({
      contextType: 'chat',
      contributions: [sub],
      hasSkillSlug: () => true,
      taken: new Set(['spec-explore']),
      warn: () => {},
    });
    expect(def.tools).toEqual(sub.tools);
    expect(def.tools).toHaveLength(5);
    // Generic entity reads only: the auditor judges criteria against criteria itself and
    // neither calls nor delegates a semantic AC ↔ entity audit.
    expect(def.tools?.some((tool) => tool.startsWith('mcp__ac-tools__'))).toBe(false);
    for (const tool of def.tools ?? []) {
      expect(NON_DELEGABLE_TOOLS).not.toContain(tool);
      // 2.2.33 (M45 `fzhla3cc`): "mutating" is the effective cell, not the name — each of
      // the generic entity reads has a host record with action `read`.
      const [, server, ...rest] = tool.split('__');
      expect(turnToolCell({ name: rest.join('__') }, { server: server! })?.dzialanie, tool).toBe('read');
    }
  });

  it('lands inside the model, effort and turn bounds with no correction', () => {
    // `model` reaches the SDK verbatim, so an out-of-enum value would reject the whole
    // entry; a `maxTurns` above the host ceiling would be silently clamped. Neither
    // happens here — and the envelope declares no budget at all, so the auditor takes the
    // host default. The omission is the declaration; asserting it keeps a later "helpful"
    // re-addition of a literal from passing unnoticed.
    const [def] = resolvePluginSubagents({
      contextType: 'chat',
      contributions: [sub],
      hasSkillSlug: () => true,
      taken: new Set(['spec-explore']),
      warn: () => {},
    });
    expect(def.model).toBe('sonnet');
    expect(def.effort).toBe('medium');
    expect(sub.maxTurns).toBeUndefined();
    expect(def.maxTurns).toBe(DEFAULT_SUBAGENT_TURNS);
    // No skills slot: four remit rules and three exclusions fit in the body, and a
    // skill file would be a second place for them to drift.
    expect(sub.attachInternalSkills).toBeUndefined();
    expect(def.skills).toBeUndefined();
  });

  it('carries the remit in its body and leaves the mechanics to the host frame', () => {
    // The four checks and the three exclusions are the orientation only this envelope
    // can supply.
    for (const marker of ['title', 'Sprzeczność AC ↔ AC', 'mNN-edge', 'verifies[]', 'M19']) {
      expect(sub.promptBody).toContain(marker);
    }
    // The auditor compares criteria with criteria and judges them itself: no AC ↔ entity
    // check, no delegation to a semantic-audit tool.
    expect(sub.promptBody).not.toContain('analyze_ac_against_entities');
    expect(sub.promptBody).not.toContain('ac-tools');
    // `list_entities` hands back a frozen { slug, title } and takes no `select`, so the
    // fourth check has no `kind` to work from unless the body says where to get it.
    expect(sub.promptBody).toContain('get_entities');
    // `ac` defaults to status = 'active', so an empty scope is ambiguous by default.
    expect(sub.promptBody).toContain("status = 'active'");
    // Mechanics the host frame owns. Restating them here is the failure mode.
    expect(sub.promptBody).not.toContain('truncated: true');
    expect(sub.promptBody).not.toContain('NEVER mutate');
    expect(sub.promptBody).not.toContain('Agent/Task');
  });

  it('routes on a description that also says when NOT to pick it', () => {
    // `description` is the whole routing surface and the host never rewrites it. The
    // neighbouring question — where the criteria ARE — belongs to a spec explorer.
    expect(sub.description).toContain('spec-explore');
    // Routing is the only guard: the host offers this subagent on pool+trust alone, so in
    // a project with `ac` deactivated the generic entity reads see no `ac` and a turn spent
    // here is wasted. The description is where that has to be said.
    expect(sub.description).toContain('nie jest');
    expect(sub.description).toContain('`ac`');
    expect(sub.description).not.toContain('ac-tools');
    expect(sub.description.toLowerCase()).toContain('read-only');
    expect(['spec-explore', 'diff-explore']).not.toContain(sub.name);
  });
});
