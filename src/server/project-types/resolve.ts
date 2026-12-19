import fs from 'node:fs';
import { configPath, DEFAULT_PROJECT_TYPE } from '../config.js';
import { MULTI_ROOT_CAPABILITY_NAME, admittedUserRootKinds, type UserRootKind } from '../../shared/root-kinds.js';
import { BRIEFS_SUBJECT, ENTITIES_SUBJECT, PAGES_SUBJECT } from '../../shared/subjects.js';
import type { ProjectCapabilities } from './capabilities.js';
import {
  hostProjectTypeRegistry,
  type ProjectTypeEntry,
  type ProjectTypeReading,
  type ProjectTypeRegistry,
} from './registry.js';

/**
 * 2.1.77 (M01 `dsh8ezbz` step 3, `u6mmds6k`; M57 `zy42cyj7`, `366wogto`; M31
 * `bzgfftsf`): the refusals of the type resolution.
 *  - `PROJECT_TYPE_UNKNOWN`  — a slug outside the type registry;
 *  - `PROJECT_TYPE_CONFLICT` — a type given from outside differs from the one in `config.json`;
 *  - `PROJECT_TYPE_MISMATCH` — `config.json` and the copy in the workspace record disagree.
 */
export type ProjectTypeErrorCode = 'PROJECT_TYPE_UNKNOWN' | 'PROJECT_TYPE_CONFLICT' | 'PROJECT_TYPE_MISMATCH';

export class ProjectTypeError extends Error {
  constructor(
    readonly code: ProjectTypeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProjectTypeError';
  }
}

/** The `pages` subject (M02). */
export const PAGES = PAGES_SUBJECT;
/** The `multi-root` switch (M01 `9t587fj1`) — one constant, kept in `root-kinds.ts`. */
export const MULTI_ROOT = MULTI_ROOT_CAPABILITY_NAME;
/** The `entities` subject (M01 `hbib9dy0`). */
export const ENTITIES = ENTITIES_SUBJECT;
/** The `briefs` subject (M21). */
export const BRIEFS = BRIEFS_SUBJECT;

/**
 * The `projectType` a project directory's `config.json` carries, read raw:
 * `undefined` when there is no file, the default (`spec`) when the file has no
 * key — an existing file without the key is a Specification and is not filled
 * in. A file that does not parse is left to the config loader (it throws there).
 */
export function readFileProjectType(cwd: string): string | undefined {
  const file = configPath(cwd);
  if (!fs.existsSync(file)) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> | null;
    const value = raw && typeof raw === 'object' ? raw.projectType : undefined;
    return typeof value === 'string' ? value : DEFAULT_PROJECT_TYPE;
  } catch {
    return DEFAULT_PROJECT_TYPE;
  }
}

export interface ResolveProjectTypeInput {
  /** The type in `config.json` (absent key = `spec`); `undefined` = no file. */
  fileType: string | undefined;
  /** The type given from outside (the new-project path of the UI); absent = none. */
  inputType?: string;
  /** The copy in the workspace record (absent field = `spec`); `undefined` = no record yet. */
  copyType?: string | null;
  types?: ProjectTypeRegistry;
}

/**
 * 2.2.8 (M57 `y7od19e7`, M01 `u6mmds6k`): the resolved type hands out the
 * Capability Model, the type's subjects and switches and the modes of its
 * cells towards other projects.
 */
export interface ResolvedProjectType extends ProjectTypeReading {
  entry: ProjectTypeEntry;
  /**
   * The project's Capability Model — the type's subjects and switches plus
   * every subject in every type; fixed for the life of the context (M57 `rdztxzb8`).
   */
  capabilities: ProjectCapabilities;
}

/**
 * Step 3 of the activation: the file's key gives the type, a file without the
 * key gives `spec`, no file gives the input type, no input the copy in the
 * workspace record, and without both `spec`. Then, in
 * this order: input ≠ file → `PROJECT_TYPE_CONFLICT`; outside the registry →
 * `PROJECT_TYPE_UNKNOWN` (no fallback to Specification); file ≠ copy →
 * `PROJECT_TYPE_MISMATCH`.
 */
export function resolveProjectType(input: ResolveProjectTypeInput): ResolvedProjectType {
  const types = input.types ?? hostProjectTypeRegistry();
  const { fileType, inputType } = input;
  // 2.1.89 (M01 `dsh8ezbz` step 3): no file and no input → the copy in the
  // project's workspace record (a registered project on a branch without
  // `config.json`); without either → Specification.
  const slug = fileType ?? inputType ?? input.copyType ?? DEFAULT_PROJECT_TYPE;
  if (fileType !== undefined && inputType !== undefined && inputType !== fileType) {
    throw new ProjectTypeError(
      'PROJECT_TYPE_CONFLICT',
      `the project type "${inputType}" differs from the type "${fileType}" in the directory's config.json`,
    );
  }
  const entry = types.get(slug);
  if (!entry) {
    throw new ProjectTypeError('PROJECT_TYPE_UNKNOWN', `unknown project type "${slug}" — not in the project-type registry`);
  }
  if (input.copyType !== undefined) {
    const copy = input.copyType ?? DEFAULT_PROJECT_TYPE;
    if (copy !== slug) {
      throw new ProjectTypeError(
        'PROJECT_TYPE_MISMATCH',
        `the project type "${slug}" in config.json differs from its copy "${copy}" in the workspace record`,
      );
    }
  }
  return { entry, ...types.readingOf(entry) };
}

/**
 * 2.1.89 (M61 `9uti5l4s`, `2zv0u219`): the user roots a project has. 2.1.169
 * (M01 `m01rootsval` pt 8): the `roots[]` entries whose `kind` the project's
 * subjects admit — `pages` with `pages`, `sources` with `sources` — so
 * the config loader's default base root never reaches the registry of a project
 * without pages (a Codebase project has no PAGES accordion and no `pages/`
 * directory), while its `sources` roots do.
 */
export function userRootsFor<R extends { kind: UserRootKind }>(roots: readonly R[], capabilities: ProjectCapabilities): R[] {
  const admitted = admittedUserRootKinds(capabilities);
  return roots.filter((r) => admitted.includes(r.kind));
}

/** M01 `m01rootsval` pt 11 — the one implementation lives in `root-kinds.ts`. */
export { multiRootViolation } from '../../shared/root-kinds.js';
