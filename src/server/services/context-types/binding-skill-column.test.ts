import { describe, expect, it } from 'vitest';
import {
  CONTEXT_TYPE_REGISTRY,
  CONTEXT_TYPE_ROWS,
  ContextTypeRegistryError,
  bindingSkillProblem,
  validateContextTypeRegistry,
} from './registry.js';
import { BASE_CELLS, type ContextTypeRow } from './row.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../project-types/entries.js';

/**
 * 2.1.121 — unit `wiazacy-skill-tury`, part `rejestr-typow-kontekstu`: every row
 * of the context-type registry declares the source of the turn's binding skill in
 * the column `Wiążący skill` (L15 `6jkqb2h4`, M44 `3f5ej79s`): the project's
 * writing style, a host skill, or `—` with a reason.
 */
describe('the `Wiążący skill` column of the context-type registry (L15 6jkqb2h4, M44 3f5ej79s)', () => {
  it('[section:3f5ej79s] every row declares a binding-skill source, and every declaration is well-formed', () => {
    expect(CONTEXT_TYPE_ROWS.length).toBeGreaterThan(0);
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(row.bindingSkill, row.value).toBeDefined();
      expect(['writing-style', 'host-skill', 'none'], row.value).toContain(row.bindingSkill.kind);
      expect(bindingSkillProblem(row), row.value).toBeNull();
    }
  });

  it('[section:iatop5pj] [section:6exnmup9] [section:jbcb06l2] chat, ask and patch take the project writing style', () => {
    expect(CONTEXT_TYPE_REGISTRY.chat.bindingSkill).toEqual({ kind: 'writing-style' });
    expect(CONTEXT_TYPE_REGISTRY.pages_reader.bindingSkill).toEqual({ kind: 'writing-style' });
    expect(CONTEXT_TYPE_REGISTRY.patch.bindingSkill).toEqual({ kind: 'writing-style' });
  });

  it('[section:t6h0l0p3] the retired value brief is gone; codebase_chat declares `—` (brief-authoring is a catalog entry, not a binding skill)', () => {
    expect(Object.keys(CONTEXT_TYPE_REGISTRY)).not.toContain('brief');
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.bindingSkill.kind).toBe('none');
  });

  it('[section:m62ctxreg] [section:pj3hrslu] [section:t6h0l0p3] code_reader, brief_implementation and codebase_chat declare `—` with a reason', () => {
    for (const value of ['code_reader', 'brief_implementation', 'codebase_chat'] as const) {
      const decl = CONTEXT_TYPE_REGISTRY[value].bindingSkill;
      expect(decl.kind, value).toBe('none');
      expect(decl.kind === 'none' && decl.reason.trim().length > 0, value).toBe(true);
    }
  });

  it('[section:7q3ny9bb] `skills:read` stays among the base cells, so a binding skill can always be opened', () => {
    expect(BASE_CELLS.self).toContain('skills:read');
    expect(BASE_CELLS.others).toContain('skills:read');
  });

  it('[section:6jkqb2h4] the start-up check passes for the host project types and refuses a malformed declaration', () => {
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
    const types = [{ slug: 't', capabilities: { subjects: ['pages', 'briefs'], switches: [] } }];
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    const ask = CONTEXT_TYPE_REGISTRY.pages_reader;
    const withDecl = (decl: unknown): ContextTypeRow => ({ ...CONTEXT_TYPE_REGISTRY.patch, bindingSkill: decl } as ContextTypeRow);
    const withoutDecl: Partial<ContextTypeRow> = { ...CONTEXT_TYPE_REGISTRY.patch };
    delete withoutDecl.bindingSkill;

    expect(() => validateContextTypeRegistry(types, [chat, ask, withoutDecl as ContextTypeRow])).toThrow(ContextTypeRegistryError);
    expect(() => validateContextTypeRegistry(types, [chat, ask, withoutDecl as ContextTypeRow])).toThrow(/mandatory/);
    expect(() => validateContextTypeRegistry(types, [chat, ask, withDecl({ kind: 'host-skill', slug: '' })])).toThrow(/without a slug/);
    expect(() => validateContextTypeRegistry(types, [chat, ask, withDecl({ kind: 'none', reason: ' ' })])).toThrow(/without a reason/);
    expect(() => validateContextTypeRegistry(types, [chat, ask, withDecl({ kind: 'plugin' })])).toThrow(/unknown binding-skill source/);

    // Each of the three sources passes when well-formed.
    expect(() => validateContextTypeRegistry(types, [chat, ask, withDecl({ kind: 'writing-style' })])).not.toThrow();
    expect(() => validateContextTypeRegistry(types, [chat, ask, withDecl({ kind: 'host-skill', slug: 'brief-authoring' })])).not.toThrow();
    expect(() => validateContextTypeRegistry(types, [chat, ask, withDecl({ kind: 'none', reason: 'no genre methodology' })])).not.toThrow();
  });
});
