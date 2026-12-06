/**
 * 2.1.115 — M65 (Brief Implementation): the port of `./brief-spec.ts` over the
 * code project's declared spec projects (M64) — the brief read by
 * `readSpecProjectBrief`, the plan validator's reads by
 * `specProjectStateShow` in its presence projection at the brief's
 * `toRelease` (2.1.118; the current state without one), and the two writes
 * over the spec project's own operations (`m65-requires-m21`,
 * `m65-requires-m23`). Built by the Codebase project's context, which
 * registers it ({@link registerBriefImplementationSpec}).
 *
 * Kept apart from `./brief-spec.ts`, which the workflow registry imports at
 * its load: this module reaches the workspace's context cache.
 */
import { DomainError } from '../services/tags.js';
import {
  readSpecProjectBrief,
  specProjectStateShow,
  specProjectWrite,
  SpecProjectReadError,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import type { CurrentStatePresence, ReleasePresence } from '../mcp/release-tools/types.js';
import { BRIEF_PATCH_CREATED_BY, type BriefImplementationSpec } from './brief-spec.js';
import type { PlanReadRejected, PlanReadResolver } from './plan-validator.js';

/** Entity reads are paged by this many slugs (one presence read each). */
const ENTITY_READ_CHUNK = 50;

/** Safety stop of the window loop of one entity read: a loop that never ends is a bug. */
const MAX_WINDOWS = 100;

/**
 * The presence read's answer that a read names nothing of the brief's project:
 * a page key whose root is no page root of the project (`INVALID_PATHS_FILTER`
 * — a well-formed key that is absent is a row `exists: false`, not an error).
 * Only this becomes "does not exist"; every other refusal — the spec project's
 * own (`SpecProjectReadError`: not declared, unavailable), an
 * unresolvable `toRelease` (`RELEASE_NOT_FOUND`, `RELEASE_CONTENT_UNAVAILABLE`),
 * a stale index of the current state (`INDEX_STALE`) — propagates, so the
 * planner sees the real refusal instead of every read reported missing.
 */
const UNKNOWN_PAGE_CODES: ReadonlySet<string> = new Set(['INVALID_PATHS_FILTER']);

function isUnknownRead(err: unknown, codes: ReadonlySet<string>): boolean {
  return !(err instanceof SpecProjectReadError) && err instanceof DomainError && codes.has(err.code);
}

/**
 * 2.1.118 (M65 `yh3s05bw`, `u8q0d4zj` "Obecność zamiast delty") — the plan
 * validator's reads of the brief's project: a PRESENCE read
 * (`spec_project_release_show` with `projection: "presence"`, M64), not the
 * release delta, so the cost grows with the items of `read` and not with the
 * size of the specification. The reference is the brief's `toRelease`; a brief
 * without one reads its project's CURRENT state (its files on disk, saved and
 * not committed included) — no release range is formed, so a brief with
 * `from_release` and no `to_release` never meets `INVALID_DIFF_RANGE`.
 *
 *  - a page: its row `exists`, its sections with their `size` (the UTF-8 bytes
 *    of each section's own body) — what the `packetKB` threshold counts;
 *  - an entity: its row `exists` with its file's `size`; a row carrying
 *    `rejected` (the payload upgrade chain refused it) is answered as refused,
 *    and the validator treats it as not existing.
 */
export function briefPlanReads(deps: SpecProjectReadsDeps, ref: { projectId: string; toRelease: string | null }): PlanReadResolver {
  const at = ref.toRelease === null ? {} : { releaseName: ref.toRelease };
  return {
    page: async (key) => {
      try {
        const shown = (await specProjectStateShow(deps, {
          specProject: ref.projectId,
          ...at,
          include: ['pages'],
          paths: [key],
          projection: 'presence',
          limit: 1,
        })) as ReleasePresence | CurrentStatePresence;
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
    entities: async (type, slugs) => {
      const out = new Map<string, number | PlanReadRejected>();
      const unique = [...new Set(slugs)];
      for (let i = 0; i < unique.length; i += ENTITY_READ_CHUNK) {
        const chunk = unique.slice(i, i + ENTITY_READ_CHUNK);
        // The response budget may cut the window short: continue from where it stopped.
        let offset = 0;
        for (let w = 0; w < MAX_WINDOWS; w++) {
          const shown = (await specProjectStateShow(deps, {
            specProject: ref.projectId,
            ...at,
            include: ['entities'],
            entityTypes: [type],
            slugs: chunk,
            projection: 'presence',
            limit: chunk.length,
            offset,
          })) as ReleasePresence | CurrentStatePresence;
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

/** The port over the code project's declared spec projects (M64). */
export function briefImplementationSpec(deps: SpecProjectReadsDeps): BriefImplementationSpec {
  return {
    readBrief: async (ref) => {
      const brief = await readSpecProjectBrief(deps, { specProject: ref.projectId, path: ref.path });
      return {
        // 2.1.121 (M21 `evyvs198`): the window is the brief's optional `origin`.
        fromRelease: brief.frontmatter.origin?.from ?? null,
        toRelease: brief.frontmatter.origin?.to ?? null,
        implemented: brief.frontmatter.implemented === true,
      };
    },
    planReads: (ref) => briefPlanReads(deps, ref),
    /**
     * 2.1.121 (M23 `m23rel01`): a patch is pinned to a release of the spec project,
     * not to the brief — the release the brief's window ends at (`origin.to`),
     * the one the implementation read. A brief without a window has no release
     * to pin a patch to: `VALIDATION`, nothing filed.
     */
    createPatch: async (ref, input) => {
      const brief = await readSpecProjectBrief(deps, { specProject: ref.projectId, path: ref.path });
      const release = brief.frontmatter.origin?.to ?? null;
      if (release === null) {
        throw new DomainError('VALIDATION', `brief '${ref.path}' has no release window: a patch is pinned to a release of the specification`);
      }
      return specProjectWrite(deps, ref.projectId, (w) =>
        w.createPatch({ release, desc: input.desc, patchKind: input.kind, body: input.body, createdBy: BRIEF_PATCH_CREATED_BY }),
      );
    },
    markBriefImplemented: (ref) =>
      specProjectWrite(deps, ref.projectId, (w) => {
        if (!w.markBriefImplemented) {
          throw new SpecProjectReadError('SPEC_PROJECT_UNAVAILABLE', `spec project '${ref.projectId}' has no briefs`, undefined, {
            status: 'no-releases',
          });
        }
        return w.markBriefImplemented(ref.path);
      }),
  };
}
