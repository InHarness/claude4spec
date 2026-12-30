import { describe, expect, it } from 'vitest';
import {
  BRIEF_HEADER,
  PATCH_HEADER,
  PLAN_HEADER,
  companionOwnerOf,
  defineHeaderContract,
  derivedPredecessor,
  executionStateFieldOf,
  fieldDomainValues,
  fieldInDomain,
  headerContractOf,
  predecessorFieldsOf,
  requiredCompanion,
  resolveExecutionState,
  resolveFieldValue,
  withResolvedExecutionState,
  type HeaderContract,
} from './root-kinds.js';

/**
 * 2.2.47 (brief §1.3, L13 `l13slice0` „Pole zmienne”, M36 `m36l4fam` /
 * `7kzxldee`) — the per-field header contract of the artifact kinds and the
 * shared pure helpers the route and the services read it through.
 */
describe('2.2.47 — per-field header contract declarations', () => {
  it('plan: `title` has no domain, `applied` is boolean, default false, the execution state', () => {
    const c = headerContractOf('plans')!;
    expect(c).toBe(PLAN_HEADER);
    expect(c.mutable).toEqual(['title', 'applied']);
    expect(c.fields?.title).toEqual({});
    expect(c.fields?.applied).toEqual({ domain: 'boolean', default: false, executionState: true });
    expect(executionStateFieldOf(c)).toBe('applied');
    expect(fieldInDomain(c, 'title', 'any string at all')).toBe(true);
    expect(fieldInDomain(c, 'applied', true)).toBe(true);
    expect(fieldInDomain(c, 'applied', 'yes')).toBe(false);
    expect(fieldDomainValues(c, 'applied')).toEqual([true, false]);
    expect(fieldDomainValues(c, 'title')).toBeUndefined();
  });

  it('brief: `implemented` is boolean, default false, the execution state', () => {
    const c = headerContractOf('briefs')!;
    expect(c).toBe(BRIEF_HEADER);
    expect(c.fields?.implemented).toEqual({ domain: 'boolean', default: false, executionState: true });
    expect(executionStateFieldOf(c)).toBe('implemented');
  });

  it('patch: `state` (pending|applied|rejected, default pending, execution state, predecessor `applied`, companion `rejected_reason` at `rejected`) and `rejected_reason`', () => {
    const c = headerContractOf('patches')!;
    expect(c).toBe(PATCH_HEADER);
    expect(c.mutable).toEqual(['state', 'rejected_reason']);
    expect(c.mutable).not.toContain('applied');
    expect(executionStateFieldOf(c)).toBe('state');
    expect(fieldDomainValues(c, 'state')).toEqual(['pending', 'applied', 'rejected']);
    expect(fieldInDomain(c, 'state', 'done')).toBe(false);
    expect(fieldInDomain(c, 'rejected_reason', 'anything')).toBe(true);
    expect(predecessorFieldsOf(c)).toEqual(['applied']);
    expect(requiredCompanion(c, 'state', 'rejected')).toBe('rejected_reason');
    expect(requiredCompanion(c, 'state', 'pending')).toBeUndefined();
    expect(requiredCompanion(c, 'state', 'applied')).toBeUndefined();
    expect(companionOwnerOf(c, 'rejected_reason')).toEqual({ field: 'state', at: 'rejected' });
    expect(companionOwnerOf(c, 'state')).toBeUndefined();
  });

  it('reverse mapping to the predecessor: applied = (state == applied)', () => {
    expect(derivedPredecessor(PATCH_HEADER, 'state', 'applied')).toEqual({ field: 'applied', value: true });
    expect(derivedPredecessor(PATCH_HEADER, 'state', 'pending')).toEqual({ field: 'applied', value: false });
    expect(derivedPredecessor(PATCH_HEADER, 'state', 'rejected')).toEqual({ field: 'applied', value: false });
    expect(derivedPredecessor(PLAN_HEADER, 'applied', true)).toBeUndefined();
  });
});

describe('2.2.47 — resolution of the execution state', () => {
  const state = (fm: Record<string, unknown>) => resolveFieldValue(PATCH_HEADER, 'state', fm);

  it('1. a predecessor that disagrees with the value derived from the field wins', () => {
    expect(state({ state: 'pending', applied: true })).toBe('applied');
    expect(state({ state: 'rejected', applied: true })).toBe('applied');
    expect(state({ state: 'applied', applied: false })).toBe('pending');
  });

  it('2. otherwise the field', () => {
    expect(state({ state: 'rejected', applied: false })).toBe('rejected');
    expect(state({ state: 'applied', applied: true })).toBe('applied');
    expect(state({ state: 'rejected' })).toBe('rejected');
  });

  it('3. otherwise the predecessor, when the field is absent', () => {
    expect(state({ applied: true })).toBe('applied');
    expect(state({ applied: false })).toBe('pending');
  });

  it('4. otherwise the default', () => {
    expect(state({})).toBe('pending');
    expect(resolveFieldValue(PLAN_HEADER, 'applied', {})).toBe(false);
    expect(resolveFieldValue(BRIEF_HEADER, 'implemented', null)).toBe(false);
  });

  it('a value outside the domain counts as an absent field; an unknown predecessor value is ignored', () => {
    expect(state({ state: 'done' })).toBe('pending');
    expect(state({ state: 'done', applied: true })).toBe('applied');
    expect(state({ state: 'rejected', applied: 'yes' })).toBe('rejected');
    expect(resolveFieldValue(PLAN_HEADER, 'applied', { applied: 'yes' })).toBe(false);
    expect(resolveFieldValue(BRIEF_HEADER, 'implemented', { implemented: true })).toBe(true);
  });

  it('a field without a domain resolves to nothing', () => {
    expect(resolveFieldValue(PLAN_HEADER, 'title', { title: 'T' })).toBeUndefined();
  });

  it('resolveExecutionState / withResolvedExecutionState put the resolved value under the field name', () => {
    expect(resolveExecutionState(PATCH_HEADER, { applied: true })).toEqual({ field: 'state', value: 'applied' });
    expect(resolveExecutionState(PLAN_HEADER, {})).toEqual({ field: 'applied', value: false });
    const fm = { type: 'patch', applied: true };
    expect(withResolvedExecutionState(PATCH_HEADER, fm)).toEqual({ type: 'patch', applied: true, state: 'applied' });
    expect(fm).toEqual({ type: 'patch', applied: true });
    const skill = headerContractOf('skills')!;
    expect(resolveExecutionState(skill, {})).toBeUndefined();
    const untouched = { title: 'x' };
    expect(withResolvedExecutionState(skill, untouched)).toBe(untouched);
  });
});

describe('2.2.47 — construction rejects invalid declarations', () => {
  const base = (fields: HeaderContract['fields'], mutable: string[] = ['a', 'b']): HeaderContract => ({
    type: 't',
    immutable: ['type'],
    mutable,
    fields,
  });

  it('accepts a valid declaration and returns it', () => {
    const c = base({ a: { domain: ['x', 'y'], default: 'x', executionState: true }, b: {} });
    expect(defineHeaderContract(c)).toBe(c);
  });

  it('refuses executionState without a domain or a default', () => {
    expect(() => defineHeaderContract(base({ a: { executionState: true } }))).toThrow(/execution state/);
    expect(() => defineHeaderContract(base({ a: { domain: 'boolean', executionState: true } }))).toThrow(/no default/);
  });

  it('refuses two execution-state fields', () => {
    expect(() =>
      defineHeaderContract(
        base({
          a: { domain: 'boolean', default: false, executionState: true },
          b: { domain: 'boolean', default: false, executionState: true },
        }),
      ),
    ).toThrow(/more than one execution-state field/);
  });

  it('refuses a domain without a default, a default outside the domain, a default without a domain', () => {
    expect(() => defineHeaderContract(base({ a: { domain: ['x'] } }))).toThrow(/no default/);
    expect(() => defineHeaderContract(base({ a: { domain: ['x'], default: 'z' } }))).toThrow(/outside its domain/);
    expect(() => defineHeaderContract(base({ a: { default: 'z' } }))).toThrow(/no domain/);
  });

  it('refuses a field contract on a key that is not mutable', () => {
    expect(() => defineHeaderContract(base({ c: {} }))).toThrow(/not mutable/);
  });

  it('refuses a mutable predecessor and a predecessor without a domain', () => {
    const pred = { field: 'b', fromField: () => true, toField: () => 'x' };
    expect(() => defineHeaderContract(base({ a: { domain: ['x'], default: 'x', predecessor: pred } }))).toThrow(/predecessor/);
    expect(() => defineHeaderContract(base({ a: { predecessor: { ...pred, field: 'old' } } }))).toThrow(/no domain/);
  });

  it('refuses a companion value outside the domain and a companion that is not mutable', () => {
    expect(() =>
      defineHeaderContract(base({ a: { domain: ['x'], default: 'x', companion: { field: 'b', at: 'z' } } })),
    ).toThrow(/outside its domain/);
    expect(() =>
      defineHeaderContract(base({ a: { domain: ['x'], default: 'x', companion: { field: 'c', at: 'x' } } })),
    ).toThrow(/another mutable field/);
  });
});
