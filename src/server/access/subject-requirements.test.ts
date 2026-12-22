/**
 * 2.2.26 — M77 `v7127atc` (L24 `3xqatxtd`): a subject's `wymaga` is written in
 * the requirement grammar of the project-type capability layer (L19
 * `5r0h4h6i`) — items joined by `+` into groups, groups joined by `|`. At start
 * every item of every group is a declared subject or switch, the requirement
 * graph — with an edge to every item of every group — has no cycle, and a
 * subject in every type stands in no group. A violation, a requirement that
 * does not parse included, stays `SUBJECT_REGISTRY_INVALID` naming the subject.
 */
import { describe, expect, it } from 'vitest';
import {
  HOST_SUBJECT_DECLARATIONS,
  SUBJECT_REGISTRY_INVALID,
  SubjectRegistryError,
  buildSubjectRegistry,
  normalizeRequirement,
  type SubjectDeclaration,
} from '../project-types/capabilities.js';

const subj = (over: Partial<SubjectDeclaration> & { id: string }): SubjectDeclaration => ({
  owner: 'MX',
  scope: 'project',
  root: null,
  artifact: false,
  inEveryType: false,
  requires: [],
  ...over,
});

/** Runs `fn`, expecting a SUBJECT_REGISTRY_INVALID refusal; returns it. */
function subjectRefusal(fn: () => unknown): SubjectRegistryError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SubjectRegistryError);
    expect((err as SubjectRegistryError).code).toBe(SUBJECT_REGISTRY_INVALID);
    return err as SubjectRegistryError;
  }
  throw new Error('expected a SUBJECT_REGISTRY_INVALID refusal, got none');
}

describe('M77 `v7127atc` — a subject `wymaga` as groups of items (2.2.26)', () => {
  it('accepts a grammar requirement with alternatives, switches as items, and the array form as one group', () => {
    const reg = buildSubjectRegistry([
      subj({ id: 'base' }),
      subj({ id: 'other' }),
      subj({ id: 'things', requires: 'base + multi-root | other' }),
      subj({ id: 'legacy', requires: ['base', 'other'] }),
      subj({ id: 'plain', requires: '—' }),
    ]);
    expect(normalizeRequirement(reg.get('things')!.requires)).toEqual([['base', 'multi-root'], ['other']]);
    expect(normalizeRequirement(reg.get('legacy')!.requires)).toEqual([['base', 'other']]);
    expect(normalizeRequirement(reg.get('plain')!.requires)).toEqual([]);
  });

  it('the host subjects still pass: their `+`-only requirements are one group each', () => {
    const reg = buildSubjectRegistry(HOST_SUBJECT_DECLARATIONS);
    expect(normalizeRequirement(reg.get('entities')!.requires)).toEqual([['pages']]);
    expect(normalizeRequirement(reg.get('patches')!.requires)).toEqual([['pages']]);
  });

  it('[ac:ac-wymaganie-ktore-nie-parsuje-sie-w-gra] a subject requirement that does not parse is SUBJECT_REGISTRY_INVALID naming the subject', () => {
    for (const bad of ['base ||', '+ base', '| base', 'base +', '(base | other)', 'base other']) {
      const err = subjectRefusal(() => buildSubjectRegistry([subj({ id: 'base' }), subj({ id: 'other' }), subj({ id: 'things', requires: bad })]));
      expect(err.declaration, bad).toBe('things');
      expect(err.message, bad).toContain('does not parse');
    }
  });

  it('an item of any group that is neither a declared subject nor a switch is refused', () => {
    const err = subjectRefusal(() => buildSubjectRegistry([subj({ id: 'base' }), subj({ id: 'things', requires: 'base | ghost' })]));
    expect(err.declaration).toBe('things');
    expect(err.message).toContain('"ghost"');
    const inGroup = subjectRefusal(() => buildSubjectRegistry([subj({ id: 'base' }), subj({ id: 'things', requires: 'base + ghost' })]));
    expect(inGroup.declaration).toBe('things');
  });

  it('a subject in every type in any alternative is refused, and an in-every-type subject has no requirement', () => {
    const named = subjectRefusal(() =>
      buildSubjectRegistry([subj({ id: 'base' }), subj({ id: 'always', inEveryType: true }), subj({ id: 'things', requires: 'base | always' })]),
    );
    expect(named.declaration).toBe('things');
    const own = subjectRefusal(() => buildSubjectRegistry([subj({ id: 'base' }), subj({ id: 'other' }), subj({ id: 'always', inEveryType: true, requires: 'base | other' })]));
    expect(own.declaration).toBe('always');
  });

  it('a cycle running through one alternative only is refused; the same graph without the back edge passes', () => {
    const cycle = subjectRefusal(() =>
      buildSubjectRegistry([
        subj({ id: 'base' }),
        subj({ id: 'alphas', requires: 'base | betas' }),
        subj({ id: 'betas', requires: 'base + alphas | multi-root' }),
      ]),
    );
    expect(['alphas', 'betas']).toContain(cycle.declaration);
    expect(cycle.message).toMatch(/cycle/);
    expect(() =>
      buildSubjectRegistry([
        subj({ id: 'base' }),
        subj({ id: 'alphas', requires: 'base | betas' }),
        subj({ id: 'betas', requires: 'base | multi-root' }),
      ]),
    ).not.toThrow();
  });
});
