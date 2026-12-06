/**
 * 2.1.115 — M65 (Brief Implementation): the port of `./brief-spec.ts`.
 *
 * 2.1.121 (M65 `spivppxm`, `yh3s05bw`, `g6kq8zug`): the brief is read from the
 * `briefs` root of the run's own project (`get-brief`, the project's
 * `BriefService`), and the plan validator's reads go to the declared
 * specification projects (M64) only in the release each `read` entry names —
 * the release checked by the same gate and release axis as a brief's origin
 * (`validateBriefOrigin`), the pages and entities by `specProjectStateShow` in
 * its presence projection at that release. The port writes nothing: the
 * patches and the brief's flag are the roles' tools. Built by the Codebase
 * project's context, which registers it ({@link registerBriefImplementationSpec}).
 *
 * Kept apart from `./brief-spec.ts`, which the workflow registry imports at
 * its load: this module reaches the workspace's context cache.
 */
import { DomainError } from '../services/tags.js';
import {
  specProjectStateShow,
  validateBriefOrigin,
  SpecProjectReadError,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import type { ReleasePresence } from '../mcp/release-tools/types.js';
import type { Brief } from '../../shared/entities.js';
import type { BriefImplementationSpec } from './brief-spec.js';
import type { PlanReadRejected, PlanReadResolver } from './plan-validator.js';

/** Entity reads are paged by this many slugs (one presence read each). */
const ENTITY_READ_CHUNK = 50;

/** Safety stop of the window loop of one entity read: a loop that never ends is a bug. */
const MAX_WINDOWS = 100;

/**
 * The presence read's answer that a read names nothing of the release: a page
 * key whose root is no page root of the project (`INVALID_PATHS_FILTER` — a
 * well-formed key that is absent is a row `exists: false`, not an error).
 * Only this becomes "does not exist"; every other refusal propagates, so the
 * planner sees the real refusal instead of every read reported missing.
 */
const UNKNOWN_PAGE_CODES: ReadonlySet<string> = new Set(['INVALID_PATHS_FILTER']);

/** The refusals of the release check that are a problem of the plan, not of the read. */
const RELEASE_PROBLEM_CODES: ReadonlySet<string> = new Set(['RELEASE_NOT_FOUND', 'VALIDATION']);

function isUnknownRead(err: unknown, codes: ReadonlySet<string>): boolean {
  return !(err instanceof SpecProjectReadError) && err instanceof DomainError && codes.has(err.code);
}

/**
 * 2.1.121 (M65 `yh3s05bw`, `u8q0d4zj` "Obecność zamiast delty") — the plan
 * validator's reads: a PRESENCE read (`spec_project_release_show` with
 * `projection: "presence"`, M64) at the release a `read` entry names, not the
 * release delta, so the cost grows with the items of `read` and not with the
 * size of the specification.
 *
 *  - the release: declared, in the workspace, ready and released — a spec
 *    project not declared or not ready, or a release it has not, is the
 *    entry's problem in one sentence;
 *  - a page: its row `exists`, its sections with their `size` (the UTF-8 bytes
 *    of each section's own body) — what the `packetKB` threshold counts;
 *  - an entity: its row `exists` with its file's `size`; a row carrying
 *    `rejected` (the payload upgrade chain refused it) is answered as refused,
 *    and the validator treats it as not existing.
 */
export function briefPlanReads(deps: SpecProjectReadsDeps): PlanReadResolver {
  return {
    release: async (specProject, release) => {
      try {
        await validateBriefOrigin(deps, { spec: specProject, from: null, to: release });
        return null;
      } catch (err) {
        if (err instanceof SpecProjectReadError) return `spec project '${specProject}' cannot be read: ${err.message}`;
        if (err instanceof DomainError && RELEASE_PROBLEM_CODES.has(err.code)) {
          return `release '${release}' does not exist in the declared spec project '${specProject}': ${err.message}`;
        }
        throw err;
      }
    },
    page: async (at, key) => {
      try {
        const shown = (await specProjectStateShow(deps, {
          specProject: at.specProject,
          releaseName: at.release,
          include: ['pages'],
          paths: [key],
          projection: 'presence',
          limit: 1,
        })) as ReleasePresence;
        const row = shown.pages?.find((p) => p.exists) ?? null;
        if (!row) return null;
        return {
          sections: (row.sections ?? []).map((s) => ({ ...(s.anchor !== null ? { anchor: s.anchor } : {}), size: s.size })),
        };
      } catch (err) {
        if (isUnknownRead(err, UNKNOWN_PAGE_CODES)) return null; // a key outside the project's page roots
        throw err;
      }
    },
    entities: async (at, type, slugs) => {
      const out = new Map<string, number | PlanReadRejected>();
      const unique = [...new Set(slugs)];
      for (let i = 0; i < unique.length; i += ENTITY_READ_CHUNK) {
        const chunk = unique.slice(i, i + ENTITY_READ_CHUNK);
        // The response budget may cut the window short: continue from where it stopped.
        let offset = 0;
        for (let w = 0; w < MAX_WINDOWS; w++) {
          const shown = (await specProjectStateShow(deps, {
            specProject: at.specProject,
            releaseName: at.release,
            include: ['entities'],
            entityTypes: [type],
            slugs: chunk,
            projection: 'presence',
            limit: chunk.length,
            offset,
          })) as ReleasePresence;
          const rows = shown.entities ?? [];
          for (const e of rows) {
            if (!e.exists) continue;
            out.set(e.slug, e.rejected ? { rejected: e.rejected.reason } : (e.size ?? 0));
          }
          offset += rows.length;
          if (rows.length === 0 || offset >= (shown.total.entities ?? 0)) break;
        }
      }
      return out;
    },
  };
}

/** What the port reads: the run project's briefs and its declared specification projects. */
export interface BriefImplementationSpecDeps {
  /** The `briefs` root of the run's own project (`get-brief`). */
  briefs: { getBrief(path: string, opts?: { full?: boolean }): Promise<Brief> };
  /** The code project's reads of its declared specification projects (M64). */
  specProjects: SpecProjectReadsDeps;
}

/** The port over the run project's briefs and its declared spec projects. */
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
    planReads: () => briefPlanReads(deps.specProjects),
  };
}
