import { Router } from 'express';
import type { CodeSpecProjectsResponse, SpecProjectScopeResponse } from '../../shared/code-spec-projects.js';
import { listCodeSpecProjects, type ListCodeSpecProjectsInput } from '../code-spec-projects/list-code-spec-projects.js';
import {
  getSpecProjectScope,
  SpecProjectReadError,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import { DomainError } from '../services/tags.js';
import { errorHandler } from './errors.js';

/** What the route reads at each request — every source as it stands, none waited for. */
export interface CodeSpecProjectsRouteDeps {
  currentProjectId: string;
  /** 2.2.8 (M64 `88s95dfu`): the `access` relation of the current project's config file, read per request (`per-operacja`). */
  readAccess: () => ListCodeSpecProjectsInput['access'];
  /** The workspace's composition, read per request. */
  workspaceProjects: () => ListCodeSpecProjectsInput['workspaceProjects'];
  /**
   * The projects' build states — the read of the workspace's project states
   * (`ProjectContextCache.readStates`, 2.1.95 M64 `nom564wa`): no request to any
   * project, the queue order kept, a failed build past its window put back at
   * the end of the queue.
   */
  states: () => ListCodeSpecProjectsInput['states'];
  readyName: ListCodeSpecProjectsInput['readyName'];
  /** 2.1.121 (M64 `nom564wa`): the number of releases of a READY project, without waiting (status `no-releases`). */
  readyReleaseCount?: ListCodeSpecProjectsInput['readyReleaseCount'];
  capabilitiesOfCopy: ListCodeSpecProjectsInput['capabilitiesOfCopy'];
  /**
   * 2.1.121 (M64 `ygpbjnpf`, endpoint `get-api-code-spec-projects-scope`): the
   * sources of `get_spec_project_scope`. Absent ⇒ the scope route is not
   * mounted (hand-built rigs).
   */
  specProjects?: SpecProjectReadsDeps;
}

/** One query value as a string, or `undefined` when absent; an array is a malformed query. */
function queryString(value: unknown, key: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new DomainError('VALIDATION', `query \`${key}\` must be given once`);
  return value;
}

/** One numeric query value; `undefined` when absent. */
function queryNumber(value: unknown, key: string): number | undefined {
  const raw = queryString(value, key);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(n)) throw new DomainError('VALIDATION', `query \`${key}\` must be a number (got '${raw}')`);
  return n;
}

/**
 * 2.1.93 (M64 `fvuiw20u`) — the module's own router, mounted at
 * `/api/code-spec-projects` (behind the project prefix) only in a project with
 * the `code-root` capability (M64 `mj4u0rz8`).
 *
 * `GET /` (endpoint `get-api-code-spec-projects`) is the `rest` rendering of
 * `list_code_spec_projects`: `200 { data: CodeSpecProjectsResponse }`, read-only,
 * no error code of its own (`kodyBledow: n/d`); the layer's envelope and codes
 * otherwise (no deviations).
 *
 * 2.1.121 (endpoint `get-api-code-spec-projects-scope`): `GET /:specProject/scope`
 * is the `rest` rendering of `get_spec_project_scope` — query `from`, `to` (both
 * or neither; `from=null` and `from=initial` name the empty state), `limit`,
 * `offset`; `200 { data: SpecProjectScopeResponse }`, read-only. Refusals in the
 * layer's envelope: 2.2.8 — `ACCESS_DENIED` → 403 first (no `releases:read`
 * toward the project, M77 `3wkpfj2n`), `SPEC_PROJECT_UNAVAILABLE` → 409 with
 * the entry's `status`, `RELEASE_NOT_FOUND` → 404, `VALIDATION`,
 * `INVALID_PAGINATION` and `INVALID_DIFF_RANGE` → 400.
 *
 * 2.1.116: the spec projects work without a confirmation on the machine — the
 * confirmation write (`PUT /confirmation`, 2.1.95) is gone, and a row carries
 * no `confirmed` field.
 */
export function codeSpecProjectsRouter(deps: CodeSpecProjectsRouteDeps): Router {
  const router = Router();

  router.get('/', (_req, res, next) => {
    try {
      const data: CodeSpecProjectsResponse = listCodeSpecProjects({
        currentProjectId: deps.currentProjectId,
        access: deps.readAccess(),
        workspaceProjects: deps.workspaceProjects(),
        states: deps.states(),
        readyName: deps.readyName,
        ...(deps.readyReleaseCount ? { readyReleaseCount: deps.readyReleaseCount } : {}),
        capabilitiesOfCopy: deps.capabilitiesOfCopy,
      });
      res.json({ data });
    } catch (err) {
      next(err);
    }
  });

  const specProjects = deps.specProjects;
  if (specProjects) {
    router.get('/:specProject/scope', async (req, res, next) => {
      try {
        const fromRaw = queryString(req.query.from, 'from');
        // The empty state on the wire: `from=null` or `from=initial` (the left-side literals of `release_diff`).
        const from = fromRaw === undefined ? undefined : fromRaw === 'null' ? null : fromRaw;
        const data: SpecProjectScopeResponse = await getSpecProjectScope(specProjects, {
          specProject: req.params.specProject,
          ...(from !== undefined ? { from } : {}),
          ...(queryString(req.query.to, 'to') !== undefined ? { to: queryString(req.query.to, 'to') } : {}),
          ...(queryNumber(req.query.limit, 'limit') !== undefined ? { limit: queryNumber(req.query.limit, 'limit') } : {}),
          ...(queryNumber(req.query.offset, 'offset') !== undefined ? { offset: queryNumber(req.query.offset, 'offset') } : {}),
        });
        res.json({ data });
      } catch (err) {
        // The remedy field of a spec-project refusal (`status`) rides in the envelope;
        // `ACCESS_DENIED` (403, with its details) is the layer's error handler's.
        if (err instanceof SpecProjectReadError) {
          res.status(409).json({
            error: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}), ...(err.extra ?? {}) },
          });
          return;
        }
        next(err);
      }
    });
  }

  router.use(errorHandler);
  return router;
}
