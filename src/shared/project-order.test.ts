import { describe, expect, it } from 'vitest';
import { compareProjectNames } from './project-order.js';

const p = (id: string, name: string) => ({ id, name });

describe('compareProjectNames', () => {
  it('orders projects alphabetically by name', () => {
    const sorted = [p('3', 'gamma'), p('1', 'alpha'), p('2', 'beta')].sort(compareProjectNames);
    expect(sorted.map((x) => x.name)).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('ignores letter case', () => {
    const sorted = [p('1', 'beta'), p('2', 'Alpha'), p('3', 'Gamma'), p('4', 'delta')].sort(
      compareProjectNames,
    );
    expect(sorted.map((x) => x.name)).toEqual(['Alpha', 'beta', 'delta', 'Gamma']);
  });

  it('breaks ties between names equal regardless of case by id', () => {
    const sorted = [p('b', 'App'), p('a', 'app'), p('c', 'APP')].sort(compareProjectNames);
    expect(sorted.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('returns 0 only for the same name and id', () => {
    expect(compareProjectNames(p('x', 'Spec'), p('x', 'spec'))).toBe(0);
    expect(compareProjectNames(p('x', 'Spec'), p('y', 'spec'))).toBeLessThan(0);
    expect(compareProjectNames(p('y', 'spec'), p('x', 'Spec'))).toBeGreaterThan(0);
  });

  it('accepts wider project records', () => {
    const a = { id: '1', name: 'b', projectType: 'spec' };
    const b = { id: '2', name: 'A', projectType: 'spec' };
    expect(compareProjectNames(a, b)).toBeGreaterThan(0);
  });
});
