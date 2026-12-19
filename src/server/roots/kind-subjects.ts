/**
 * 2.2.8 (L13 `l13slice0` `przedmiot`, brief §1.3) — the registration check of
 * the root kinds against the subject registry (L24).
 *
 * Every root-kind declaration names, in its mandatory `subject` field, the
 * subject whose root it is. Registration of the kinds fails when:
 *  - the field is missing (or empty);
 *  - it names an id outside the subject registry;
 *  - two kinds name the same subject — one kind belongs to exactly one subject.
 * Beside these, the named subject must have a root and that root must be this
 * kind (the subject's back-pointer, checked from both sides with the subject
 * registry's own `SUBJECT_REGISTRY_INVALID` check).
 *
 * The check runs once per process, after the subject registry and before the
 * first root registry is built; a faulty declaration stops the start.
 */
import { KIND_DECLARATIONS } from '../../shared/root-kinds.js';
import { hostSubjectRegistry, type SubjectRegistry } from '../project-types/capabilities.js';

export const ROOT_REGISTRY_INVALID = 'ROOT_REGISTRY_INVALID';

/** Start-time refusal of a root-kind declaration, naming the faulty kind. */
export class RootRegistryError extends Error {
  readonly code = ROOT_REGISTRY_INVALID;
  /** The faulty declaration: a root kind. */
  readonly declaration: string;
  constructor(declaration: string, message: string) {
    super(`${ROOT_REGISTRY_INVALID}: ${declaration} — ${message}`);
    this.name = 'RootRegistryError';
    this.declaration = declaration;
  }
}

/** The shape of a declaration the check reads — the kind and its `subject` field. */
export interface KindSubjectDeclaration {
  kind: string;
  subject?: unknown;
}

/**
 * Validates the `subject` field of every root-kind declaration against the
 * subject registry. Throws {@link RootRegistryError} naming the faulty kind.
 */
export function assertRootKindSubjects(
  kinds: Readonly<Record<string, KindSubjectDeclaration>>,
  subjects: SubjectRegistry,
): void {
  const owner = new Map<string, string>();
  for (const [key, decl] of Object.entries(kinds)) {
    const kind = decl.kind ?? key;
    const subject = decl.subject;
    if (typeof subject !== 'string' || subject === '') {
      throw new RootRegistryError(kind, 'the declaration names no subject — every root kind carries a mandatory subject');
    }
    const entry = subjects.get(subject);
    if (!entry) {
      throw new RootRegistryError(kind, `its subject "${subject}" is not declared in the subject registry`);
    }
    const other = owner.get(subject);
    if (other !== undefined) {
      throw new RootRegistryError(kind, `its subject "${subject}" is already the subject of the root kind "${other}"`);
    }
    if (entry.root !== kind) {
      throw new RootRegistryError(
        kind,
        `its subject "${subject}" has ${entry.root === null ? 'no root' : `the root "${entry.root}"`}, not this kind`,
      );
    }
    owner.set(subject, kind);
  }
}

let hostChecked = false;

/** The host's root kinds against the host's subject registry — validated once per process. */
export function assertHostRootKindSubjects(): void {
  if (hostChecked) return;
  assertRootKindSubjects(KIND_DECLARATIONS, hostSubjectRegistry());
  hostChecked = true;
}
