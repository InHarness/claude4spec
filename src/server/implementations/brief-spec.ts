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
 *  - 2.1.122 (M65 `u8q0d4zj`): the module's plan validator is gone — the
 *    planner checks its plan itself, so the port reads no specification project;
 *  - the builder (and the fixer) files a deviation patch with `create_patch`,
 *    a tool of `implementation-tools`; 2.1.122 (M65 `zz8f1kjj`): the auditor
 *    no longer marks the brief — the node `finalize` does, after the verdict
 *    `complete`, through {@link BriefImplementationSpec.markImplemented}.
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
   * 2.1.122 (M65 `zz8f1kjj`, spec-operation `mark-brief-implemented`): sets
   * `implemented: true` in the brief of the run's own project (a repeat is a
   * no-op). Refuses as that operation does (`BRIEF_NOT_FOUND`, …). Absent — the
   * project cannot mark its briefs.
   */
  markImplemented?(ref: BriefRef): Promise<void>;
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
    throw new Error(`brief-implementation: the project at ${projectDir} has no briefs`);
  }
  return spec;
}
