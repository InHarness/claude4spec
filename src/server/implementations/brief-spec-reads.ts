/**
 * 2.1.115 — M65 (Brief Implementation): the port of `./brief-spec.ts` over the
 * code project's declared, confirmed spec projects (M64) — the brief read by
 * `get_spec_project_brief`, the plan validator's reads by
 * `spec_project_release_diff` at the brief's `toRelease`, and the two writes
 * over the spec project's own operations (`m65-requires-m21`,
 * `m65-requires-m23`). Built by the Codebase project's context, which
 * registers it ({@link registerBriefImplementationSpec}).
 *
 * Kept apart from `./brief-spec.ts`, which the workflow registry imports at
 * its load: this module reaches the workspace's context cache.
 */
import { DomainError } from '../services/tags.js';
import {
  getSpecProjectBrief,
  specProjectReleaseDiff,
  specProjectWrite,
  SpecProjectReadError,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import type { MCPEntityDelta, MCPPageDeltaLight } from '../mcp/release-tools/types.js';
import { BRIEF_PATCH_CREATED_BY, type BriefImplementationSpec } from './brief-spec.js';
import type { PlanReadResolver } from './plan-validator.js';

/** Entity reads are paged by this many slugs (the release diff's window). */
const ENTITY_READ_CHUNK = 50;

/**
 * The release delta's answer that a read names nothing of the brief's project:
 * a page key whose root is no page root of the project (`INVALID_PATHS_FILTER`
 * — a well-formed key that is absent is an empty delta, not an error), and an
 * entity type the delta refuses as a filter. Only these become "does not
 * exist"; every other refusal — the spec project's own (`SpecProjectReadError`:
 * not declared, not confirmed, unavailable), an unresolvable `toRelease`
 * (`RELEASE_NOT_FOUND`, `VALIDATION`, `INVALID_DIFF_RANGE`) — propagates, so
 * the planner sees the real refusal instead of every read reported missing.
 */
const UNKNOWN_PAGE_CODES: ReadonlySet<string> = new Set(['INVALID_PATHS_FILTER']);
const UNKNOWN_ENTITY_TYPE_CODES: ReadonlySet<string> = new Set(['INVALID_ENTITY_TYPES_FILTER']);

function isUnknownRead(err: unknown, codes: ReadonlySet<string>): boolean {
  return !(err instanceof SpecProjectReadError) && err instanceof DomainError && codes.has(err.code);
}

/** The plan validator's reads of the brief's project at `toRelease` (the delta from the beginning). */
export function briefPlanReads(deps: SpecProjectReadsDeps, ref: { projectId: string; toRelease: string }): PlanReadResolver {
  return {
    page: async (key) => {
      try {
        const diff = await specProjectReleaseDiff(deps, {
          specProject: ref.projectId,
          fromReleaseName: null,
          toReleaseName: ref.toRelease,
          include: ['pages'],
          paths: [key],
          summaryOnly: true,
        });
        const page = (diff.pages as MCPPageDeltaLight[] | undefined)?.[0];
        if (!page || page.op === 'delete') return null;
        return { sections: (page.sectionMap ?? []).map((s) => ({ anchor: s.anchor, size: s.size })) };
      } catch (err) {
        if (isUnknownRead(err, UNKNOWN_PAGE_CODES)) return null; // a key outside the project's page roots
        throw err;
      }
    },
    entities: async (type, slugs) => {
      const out = new Map<string, number>();
      for (let i = 0; i < slugs.length; i += ENTITY_READ_CHUNK) {
        const chunk = slugs.slice(i, i + ENTITY_READ_CHUNK);
        try {
          const diff = await specProjectReleaseDiff(deps, {
            specProject: ref.projectId,
            fromReleaseName: null,
            toReleaseName: ref.toRelease,
            include: ['entities'],
            entityTypes: [type],
            slugs: chunk,
            limit: chunk.length,
          });
          for (const e of (diff.entities ?? []) as MCPEntityDelta[]) {
            if (e.op === 'delete') continue;
            out.set(e.slug, e.after ? JSON.stringify(e.after).length : 0);
          }
        } catch (err) {
          if (isUnknownRead(err, UNKNOWN_ENTITY_TYPE_CODES)) return out; // a type the delta refuses: none of its slugs exist
          throw err;
        }
      }
      return out;
    },
  };
}

/** The port over the code project's declared, confirmed spec projects (M64). */
export function briefImplementationSpec(deps: SpecProjectReadsDeps): BriefImplementationSpec {
  return {
    readBrief: async (ref) => {
      const brief = await getSpecProjectBrief(deps, { specProject: ref.projectId, path: ref.path });
      return {
        fromRelease: brief.frontmatter.from_release ?? null,
        toRelease: brief.frontmatter.to_release ?? null,
        implemented: brief.frontmatter.implemented === true,
      };
    },
    planReads: (ref) => briefPlanReads(deps, ref),
    createPatch: (ref, input) =>
      specProjectWrite(deps, ref.projectId, (w) =>
        w.createPatch({ brief: ref.path, desc: input.desc, patchKind: input.kind, body: input.body, createdBy: BRIEF_PATCH_CREATED_BY }),
      ),
    markBriefImplemented: (ref) => specProjectWrite(deps, ref.projectId, (w) => w.markBriefImplemented(ref.path)),
  };
}
