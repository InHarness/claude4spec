/**
 * 2.1.115 — M65 (Brief Implementation): what the workflow `brief-implementation`
 * (`./workflow.ts`) reads and writes in the brief's specification project.
 * The engine (M66) knows no specification project, so the declaration reaches
 * it through this port: the brief's window and flag (`get-spec-project-brief`),
 * the reads the plan validator checks a unit's `read` against
 * (`spec-project-release-show`, presence, at the brief's `toRelease` or the
 * current state — 2.1.118), the deviation
 * patch (`create-patch`, M23) and the closing mark (`mark-brief-implemented`,
 * M21). Every call goes through the code project's read of its declared spec
 * projects (M64), which checks only the project's membership in the workspace
 * and its state (2.1.116: no confirmation on the machine). The port itself is built by
 * `./brief-spec-reads.ts`.
 *
 * The port of a Codebase project is registered by its project context
 * ({@link registerBriefImplementationSpec}) and found by the run's project
 * directory ({@link briefImplementationSpecFor}) — a process-wide map,
 * lifetime `proces`, one entry per project directory, replaced when the
 * project's context is built again.
 *
 * This module imports no value beyond `node:path`: the workflow registry
 * loads it at its own import.
 */
import path from 'node:path';
import type { ImplementationDeviationKind } from '../../shared/implementations.js';
import type { PlanReadResolver } from './plan-validator.js';

/** A brief in its specification project. */
export interface BriefRef {
  projectId: string;
  /** The brief's path in the specification project's briefs root. */
  path: string;
}

/** The brief's window and flag, from its frontmatter. */
export interface BriefWindow {
  fromRelease: string | null;
  toRelease: string | null;
  implemented: boolean;
}

/** The brief's specification project, as the workflow `brief-implementation` uses it. */
export interface BriefImplementationSpec {
  /** The brief's window and flag. Refuses as the M64 read does (`SPEC_PROJECT_UNAVAILABLE`, …). */
  readBrief(ref: BriefRef): Promise<BriefWindow>;
  /**
   * What the plan validator checks `read` against: the presence read at
   * `toRelease` of the brief, or — `null`, a brief without `to_release` — at
   * the current state of the brief's project.
   */
  planReads(ref: BriefRef & { toRelease: string | null }): PlanReadResolver;
  /** `create-patch` against the release the brief's window ends at (2.1.121, M23 `m23rel01`); answers the patch's path. */
  createPatch(ref: BriefRef, input: { kind: ImplementationDeviationKind; desc: string; body: string }): Promise<{ path: string }>;
  /** `mark-brief-implemented` on the brief. */
  markBriefImplemented(ref: BriefRef): Promise<void>;
}

/** `createdBy` of the patches the workflow files. */
export const BRIEF_PATCH_CREATED_BY = 'brief-implementation';

const SPECS = new Map<string, BriefImplementationSpec>();

/** Registers the port of the Codebase project at `projectDir`; a second call replaces the first. */
export function registerBriefImplementationSpec(projectDir: string, spec: BriefImplementationSpec): void {
  SPECS.set(path.resolve(projectDir), spec);
}

/** Drops the port of the project at `projectDir` (its context left service). */
export function unregisterBriefImplementationSpec(projectDir: string): void {
  SPECS.delete(path.resolve(projectDir));
}

/**
 * The port of the run's project. A project without one (no M64 reads, no
 * `code-write`) cannot reach a brief: the call throws, naming the project.
 */
export function briefImplementationSpecFor(projectDir: string): BriefImplementationSpec {
  const spec = SPECS.get(path.resolve(projectDir));
  if (!spec) {
    throw new Error(`brief-implementation: the project at ${projectDir} has no read of its declared specification projects`);
  }
  return spec;
}
