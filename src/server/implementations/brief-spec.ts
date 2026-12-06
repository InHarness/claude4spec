/**
 * 2.1.115 — M65 (Brief Implementation): what the workflow `brief-implementation`
 * (`./workflow.ts`) reads outside the engine. The engine (M66) knows no brief
 * and no specification project, so the declaration reaches them through this
 * port.
 *
 * 2.1.121 (M65 `spivppxm`, `zz8f1kjj`, `yh3s05bw`, `5zaq4wxl`):
 *  - the brief lives in the `briefs` root of the run's own (Codebase) project
 *    and is read there (`get-brief`); its optional `origin` is a note for a
 *    person and conditions nothing in the run;
 *  - the plan validator reads the declared specification projects only in a
 *    released release each `read` entry names (`spec-project-release-show`,
 *    presence), never in their current state;
 *  - the port no longer writes: the builder files a deviation patch with
 *    `create_patch` and the auditor marks the brief with
 *    `mark_brief_implemented`, both role tools of `implementation-tools`.
 *
 * The port itself is built by `./brief-spec-reads.ts`. The port of a Codebase
 * project is registered by its project context
 * ({@link registerBriefImplementationSpec}) and found by the run's project
 * directory ({@link briefImplementationSpecFor}) — a process-wide map,
 * lifetime `proces`, one entry per project directory, replaced when the
 * project's context is built again.
 *
 * This module imports no value beyond `node:path`: the workflow registry
 * loads it at its own import.
 */
import path from 'node:path';
import type { BriefOrigin } from '../../shared/entities.js';
import type { PlanReadResolver } from './plan-validator.js';

/** A brief of the run's own project: its path in the project's `briefs` root. */
export interface BriefRef {
  projectId: string;
  /** The brief's path in the project's briefs root. */
  path: string;
}

/** The brief as the workflow reads it. */
export interface BriefContent {
  body: string;
  /** The optional origin — a note for a person; `null` for a brief from a conversation. */
  origin: BriefOrigin | null;
  implemented: boolean;
}

/** What the workflow `brief-implementation` reads outside the engine. */
export interface BriefImplementationSpec {
  /** The brief in the run's own project (`get-brief`). Refuses as that read does (`BRIEF_NOT_FOUND`, …). */
  readBrief(ref: BriefRef): Promise<BriefContent>;
  /**
   * What the plan validator checks `read` against: the declared specification
   * projects, each at the release the entry names (presence reads).
   */
  planReads(): PlanReadResolver;
}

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
 * The port of the run's project. A project without one (no briefs, no M64
 * reads, no `code-write`) cannot reach a brief: the call throws, naming the project.
 */
export function briefImplementationSpecFor(projectDir: string): BriefImplementationSpec {
  const spec = SPECS.get(path.resolve(projectDir));
  if (!spec) {
    throw new Error(`brief-implementation: the project at ${projectDir} has no briefs or no read of its declared specification projects`);
  }
  return spec;
}
