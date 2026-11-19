import express, { Router } from 'express';
import type {
  CodeSpecProjectsConfirmationRequest,
  CodeSpecProjectsConfirmationResponse,
  CodeSpecProjectsResponse,
} from '../../shared/code-spec-projects.js';
import { listCodeSpecProjects, type ListCodeSpecProjectsInput } from '../code-spec-projects/list-code-spec-projects.js';
import { invalidProjectIds, ProjectIdSyntaxError } from '../workspace/project-id.js';
import { DomainError } from '../services/tags.js';
import { errorHandler } from './errors.js';

/** What the route reads at each request — every source as it stands, none waited for. */
export interface CodeSpecProjectsRouteDeps {
  currentProjectId: string;
  /** `code.specProjects` of the current project's config file, read per request (`per-operacja`). */
  readSpecProjects: () => readonly string[];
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
  capabilitiesOfCopy: ListCodeSpecProjectsInput['capabilitiesOfCopy'];
  /** 2.1.95: the code project's stored consents (`confirmedSpecProjects`), read per request; absent = none. */
  confirmedSpecProjects?: () => NonNullable<ListCodeSpecProjectsInput['confirmedSpecProjects']>;
  /** 2.1.95: a project's current path in the workspace view; `null` = not in the workspace. */
  currentPath?: (projectId: string) => string | null;
  /**
   * 2.1.95: M31's `setSpecProjectsConfirmation`, bound to the current project
   * and its workspace — `confirmed` (the ids confirmed after the write) and
   * `ignored` (ids not written). Throws `ProjectIdSyntaxError` on a bad id.
   */
  confirmSpecProjects?: (keep: string[], confirm: string[]) => { confirmed: string[]; ignored: string[] };
}

/** The request DTO's rule: `keep` and `confirm` are arrays of strings (their syntax: checked whole, below). */
function parseConfirmationRequest(body: unknown): CodeSpecProjectsConfirmationRequest {
  const b = body as Partial<CodeSpecProjectsConfirmationRequest> | undefined;
  const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (!isIds(b?.keep) || !isIds(b?.confirm)) {
    throw new DomainError('INVALID_ARGUMENT', 'keep and confirm must be arrays of project ids');
  }
  return { keep: b.keep, confirm: b.confirm };
}

/**
 * 2.1.93 (M64 `fvuiw20u`) — the module's own router, mounted at
 * `/api/code-spec-projects` (behind the project prefix) only in a project with
 * the `code-root` capability (M64 `mj4u0rz8`).
 *
 * `GET /` (endpoint `get-api-code-spec-projects`) is the `rest` rendering of
 * `list_code_spec_projects`: `200 { data: CodeSpecProjectsResponse }`, read-only,
 * no error code of its own (`kodyBledow: n/d`); the layer's envelope and codes
 * otherwise (no deviations). 2.1.95: each row carries `confirmed`.
 *
 * `PUT /confirmation` (2.1.95, endpoint `put-api-code-spec-projects-confirmation`):
 * body `CodeSpecProjectsConfirmationRequest` `{ keep, confirm }`. One id outside
 * the project-id syntax refuses the whole write — `400 INVALID_ARGUMENT` —
 * before anything is filtered or written. Only ids present in
 * `code.specProjects` stay in `keep` and `confirm` (unlike the skill-uses
 * confirmation, an id outside the list is not accepted: a consent does not
 * survive the removal of its entry, so there is nothing to keep); the rest is
 * delegated to M31's `setSpecProjectsConfirmation`. `ignored` carries the ids
 * filtered out, then the ids the core did not write. `200 { data:
 * CodeSpecProjectsConfirmationResponse }`.
 */
export function codeSpecProjectsRouter(deps: CodeSpecProjectsRouteDeps): Router {
  const router = Router();

  router.get('/', (_req, res, next) => {
    try {
      const data: CodeSpecProjectsResponse = listCodeSpecProjects({
        currentProjectId: deps.currentProjectId,
        specProjects: deps.readSpecProjects(),
        workspaceProjects: deps.workspaceProjects(),
        states: deps.states(),
        readyName: deps.readyName,
        capabilitiesOfCopy: deps.capabilitiesOfCopy,
        confirmedSpecProjects: deps.confirmedSpecProjects?.() ?? [],
        ...(deps.currentPath ? { currentPath: deps.currentPath } : {}),
      });
      res.json({ data });
    } catch (err) {
      next(err);
    }
  });

  const confirmSpecProjects = deps.confirmSpecProjects;
  if (confirmSpecProjects) {
    router.put('/confirmation', express.json(), (req, res, next) => {
      try {
        const { keep, confirm } = parseConfirmationRequest(req.body);
        const bad = invalidProjectIds([...keep, ...confirm]);
        if (bad.length > 0) throw new DomainError('INVALID_ARGUMENT', new ProjectIdSyntaxError(bad).message);
        const declared = new Set(deps.readSpecProjects());
        const filteredOut: string[] = [];
        const onList = (ids: string[]) =>
          ids.filter((id) => {
            if (declared.has(id)) return true;
            if (!filteredOut.includes(id)) filteredOut.push(id);
            return false;
          });
        const keptIds = onList(keep);
        const confirmedIds = onList(confirm);
        let result: { confirmed: string[]; ignored: string[] };
        try {
          result = confirmSpecProjects(keptIds, confirmedIds);
        } catch (err) {
          if (err instanceof ProjectIdSyntaxError) throw new DomainError('INVALID_ARGUMENT', err.message);
          throw err;
        }
        const data: CodeSpecProjectsConfirmationResponse = {
          confirmedSpecProjects: result.confirmed,
          ignored: [...filteredOut, ...result.ignored.filter((id) => !filteredOut.includes(id))],
        };
        res.json({ data });
      } catch (err) {
        next(err);
      }
    });
  }

  router.use(errorHandler);
  return router;
}
