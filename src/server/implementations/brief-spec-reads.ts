/**
 * 2.1.115 — M65 (Brief Implementation): the port of `./brief-spec.ts`.
 *
 * 2.1.121 (M65 `spivppxm`, `g6kq8zug`): the brief is read from the `briefs`
 * root of the run's own project (`get-brief`, the project's `BriefService`).
 * Built by the Codebase project's context, which registers it
 * ({@link registerBriefImplementationSpec}).
 *
 * 2.1.122 (M65 `zz8f1kjj`, `u8q0d4zj`): the module's plan validator is gone —
 * the planner checks the conditions of its plan itself (its node's prompt in
 * the description), so the port no longer reads the declared specification
 * projects. It writes only the brief's flag, for the node `finalize`.
 *
 * Kept apart from `./brief-spec.ts`, which the workflow registry imports at
 * its load: this module reaches the workspace's context cache.
 */
import type { Brief } from '../../shared/entities.js';
import type { BriefImplementationSpec } from './brief-spec.js';

/** What the port reads: the run project's briefs. */
export interface BriefImplementationSpecDeps {
  /** The `briefs` root of the run's own project (`get-brief`). */
  briefs: {
    getBrief(path: string, opts?: { full?: boolean }): Promise<Brief>;
    /** 2.1.122 (M65 `zz8f1kjj`, M21 `mb8v7ra9`): the flag `implemented` the node `finalize` sets. */
    updateFrontmatter?(opts: { path: string; patch: { implemented?: boolean }; changedBy: 'agent' }): Promise<unknown>;
  };
}

/** The port over the run project's briefs. */
export function briefImplementationSpec(deps: BriefImplementationSpecDeps): BriefImplementationSpec {
  return {
    readBrief: async (ref) => {
      const brief = await deps.briefs.getBrief(ref.path, { full: true });
      return {
        body: brief.body,
        origin: brief.frontmatter.origin ?? null,
        implemented: brief.frontmatter.implemented === true,
      };
    },
    markImplemented: async (ref) => {
      if (!deps.briefs.updateFrontmatter) throw new Error(`brief '${ref.path}' cannot be marked: this project's briefs take no frontmatter change`);
      await deps.briefs.updateFrontmatter({ path: ref.path, patch: { implemented: true }, changedBy: 'agent' });
    },
  };
}
