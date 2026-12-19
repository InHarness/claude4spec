/**
 * 2.2.8 (L13 `l13slice0` `przedmiot`, brief §1.3) — the registration check of
 * the root kinds against the subject registry (`ROOT_REGISTRY_INVALID`).
 */
import { describe, expect, it } from 'vitest';
import { KIND_DECLARATIONS } from '../../shared/root-kinds.js';
import { buildSubjectRegistry, HOST_SUBJECT_DECLARATIONS } from '../project-types/capabilities.js';
import {
  assertHostRootKindSubjects,
  assertRootKindSubjects,
  RootRegistryError,
  ROOT_REGISTRY_INVALID,
  type KindSubjectDeclaration,
} from './kind-subjects.js';

const subjects = () => buildSubjectRegistry(HOST_SUBJECT_DECLARATIONS);

/** Runs the check and returns the refusal it throws (fails the test when it does not throw). */
function refusal(kinds: Record<string, KindSubjectDeclaration>): RootRegistryError {
  try {
    assertRootKindSubjects(kinds, subjects());
  } catch (err) {
    expect(err).toBeInstanceOf(RootRegistryError);
    return err as RootRegistryError;
  }
  throw new Error('expected ROOT_REGISTRY_INVALID, the check passed');
}

describe('assertRootKindSubjects — ROOT_REGISTRY_INVALID (2.2.8)', () => {
  it('refuses a kind declaration without a subject (missing or empty)', () => {
    const missing = refusal({ pages: { kind: 'pages' } });
    expect(missing.code).toBe(ROOT_REGISTRY_INVALID);
    expect(missing.declaration).toBe('pages');
    expect(missing.message).toMatch(/names no subject/);

    const empty = refusal({ plans: { kind: 'plans', subject: '' } });
    expect(empty.code).toBe(ROOT_REGISTRY_INVALID);
    expect(empty.declaration).toBe('plans');
    expect(empty.message).toMatch(/names no subject/);
  });

  it('refuses a subject id outside the subject registry', () => {
    const err = refusal({ pages: { kind: 'pages', subject: 'no-such-subject' } });
    expect(err.code).toBe(ROOT_REGISTRY_INVALID);
    expect(err.declaration).toBe('pages');
    expect(err.message).toMatch(/"no-such-subject" is not declared in the subject registry/);
  });

  it('refuses two kinds naming the same subject, naming the second one', () => {
    const err = refusal({
      pages: { kind: 'pages', subject: 'pages' },
      docs: { kind: 'docs', subject: 'pages' },
    });
    expect(err.code).toBe(ROOT_REGISTRY_INVALID);
    expect(err.declaration).toBe('docs');
    expect(err.message).toMatch(/already the subject of the root kind "pages"/);
  });

  it('refuses a subject whose root is not this kind (back-pointer mismatch)', () => {
    const otherRoot = refusal({ docs: { kind: 'docs', subject: 'pages' } });
    expect(otherRoot.code).toBe(ROOT_REGISTRY_INVALID);
    expect(otherRoot.declaration).toBe('docs');
    expect(otherRoot.message).toMatch(/has the root "pages", not this kind/);

    const noRoot = refusal({ commands: { kind: 'commands', subject: 'commands' } });
    expect(noRoot.code).toBe(ROOT_REGISTRY_INVALID);
    expect(noRoot.declaration).toBe('commands');
    expect(noRoot.message).toMatch(/has no root, not this kind/);
  });

  it('accepts the host root-kind declarations', () => {
    expect(() => assertRootKindSubjects(KIND_DECLARATIONS, subjects())).not.toThrow();
    expect(() => assertHostRootKindSubjects()).not.toThrow();
  });
});
