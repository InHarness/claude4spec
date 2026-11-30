import { Router, type Response } from 'express';
import { DomainError } from '../services/tags.js';
import { httpStatusForCode } from '../operations/error-codes.js';
import { errorHandler } from './errors.js';
import {
  ImplementationFileError,
  ImplementationIdError,
  isValidImplementationId,
  listImplementationIds,
  readImplementationFile,
  type ImplementationsRoot,
} from '../implementations/implementation-file.js';
import { implementationsDirIgnored, IMPLEMENTATIONS_DIR_UNIGNORE_LINE, unitCommitShas } from '../implementations/code-git.js';
import {
  ANSWER_NOT_EXPECTED,
  ANSWER_REQUIRED,
  BRIEF_FILE_NAME_INVALID,
  IMPLEMENTATION_DONE,
  IMPLEMENTATION_NOT_FOUND,
  IMPLEMENTATION_RUNNING,
  IMPLEMENTATIONS_DIR_IGNORED,
  WORKTREE_NOT_CLEAN,
  type ImplementationState,
  type StartImplementationInput,
  type StartImplementationResult,
} from '../implementations/implementation-loop.js';
import {
  implementationReport,
  reportCommits,
  type ImplementationDetail,
  type ImplementationFile,
  type ImplementationListRow,
  type ImplementationReport,
  type ImplementationRunRow,
  type ImplementationsListResponse,
  type ImplementationStartResponse,
} from '../../shared/implementations.js';

/**
 * 2.1.103 — M65 (Brief Implementation), API (L4 `yll3aauz`): the module's own
 * router, `własny router: /api/implementations` (behind the project prefix). It
 * is mounted only where M65 is mounted — a Codebase project with the
 * `code-write` capability (`MODULE_REQUIREMENTS.M65`), whose project context
 * exposes the loop (`ProjectContext.implementationLoop`). Elsewhere the path
 * does not exist. The module brings no entity type.
 *
 *  - `GET /` (`get-api-implementations`) — the implementations of the code
 *    project, read from the working tree, each with its computed `state` and its
 *    unit counts. No database. The layer's window (`limit`/`offset`, 50, max 200).
 *    2.1.109: beside the rows, `runs` — the Runs implementing briefs of this
 *    project, from the Runs registry, with their state ({@link ImplementationsRouterDeps.runs}).
 *  - `GET /:id` (`get-api-implementations-id`) — the file, its `state`, and for
 *    every `committed` unit the sha of its commit, found in history by the
 *    trailers `C4s-Implementation` + `C4s-Unit` (the file never holds a sha).
 *  - `POST /` (`post-api-implementations`) — orders a start (`{ brief, new? }`),
 *    a resume (`{ id }`) or a resume with an answer (`{ id, answer }`) and
 *    answers `202` with the id before the loop's first step: the start does not
 *    wait for the loop (the deviation of the field `Kody`, M65 `yll3aauz`).
 *
 * The router decides nothing about the loop: every refusal is the loop's
 * (`startImplementation`), thrown under the lock before the run; the router maps
 * its code onto the status the endpoint record lists. The router never writes
 * the implementation file (M65 `ao0op0lo`: the interface does not write it).
 *
 * 2.1.107 (M65 `on2dufms`): both reads take the files from the root of the
 * `implementations` kind, resolved from the registry by kind
 * ({@link ImplementationsRouterDeps.implementations}) — no directory literal,
 * and no assumption that the files lie under the code root.
 */
export interface ImplementationsRouterDeps {
  /** The code root — the `sources` root's directory; where git runs (commit shas, `check-ignore`). */
  codeRoot: string;
  /** 2.1.107 — the root of the `implementations` kind: where the implementation files are read. */
  implementations: ImplementationsRoot;
  /** `ProjectContext.implementationLoop.start`: returns before the loop's first step. */
  start: (input: StartImplementationInput) => Promise<StartImplementationResult>;
  /** The state as seen from outside (the file and the loop lock). */
  state: (file: ImplementationFile) => ImplementationState;
  /**
   * 2.1.109 (M65 `y5fht61t`) — the final report of an implementation that is
   * not running, from the file, its state and the unit shas found in history
   * (`finalReport` of the loop, which also knows a run that stopped on an
   * error). Absent: the report follows from the file and the state alone.
   */
  report?: (file: ImplementationFile, state: Exclude<ImplementationState, 'running'>, shas: ReadonlyMap<string, string>) => ImplementationReport;
  /**
   * 2.1.109 (endpoint `get-api-implementations`, M65 `4e4yjrq8`) — the Runs
   * implementing briefs whose project is this project, each with its state
   * (`listImplementationRuns`). It never refuses: a Run that cannot be read is
   * in the list with the unknown state. Absent (no Runs in this process): `[]`.
   */
  runs?: () => Promise<ImplementationRunRow[]>;
}

/**
 * The statuses of the endpoint record `post-api-implementations` (and the
 * `404` of `get-api-implementations-id`). `202` and `422` are the module's
 * declared deviation from the layer's closed `Kody` list.
 */
export const IMPLEMENTATION_STATUS_FOR_CODE: Readonly<Record<string, number>> = Object.freeze({
  [IMPLEMENTATION_RUNNING]: 409,
  [IMPLEMENTATION_DONE]: 409,
  [IMPLEMENTATIONS_DIR_IGNORED]: 409,
  [WORKTREE_NOT_CLEAN]: 409,
  // The record lists it; the loop raises no such refusal — a moved HEAD is the
  // `unclear-state` waiting of M65 `7x7v80zd` (decisions.md, dev-0015).
  HEAD_MOVED: 409,
  SPEC_PROJECT_NOT_CONFIRMED: 422,
  // ASSUMPTION:implementation-spec-project-not-declared — the record names only
  // `SPEC_PROJECT_NOT_CONFIRMED`; `yll3aauz` puts every refusal of the pin to the
  // spec project under `422`, and an undeclared spec project is one of them.
  SPEC_PROJECT_NOT_DECLARED: 422,
  [ANSWER_NOT_EXPECTED]: 422,
  [ANSWER_REQUIRED]: 422,
  // ASSUMPTION:implementation-brief-file-name — a start of a brief whose file
  // name cannot be an id: the body is well formed, the brief exists, the start
  // cannot be served (dev-0017).
  [BRIEF_FILE_NAME_INVALID]: 422,
  BRIEF_NOT_FOUND: 404,
  [IMPLEMENTATION_NOT_FOUND]: 404,
});

/** The layer's window (L4 `Paginacja`). */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function implementationsRouter(deps: ImplementationsRouterDeps): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const q = req.query as Record<string, unknown>;
      const limit = windowParam(q.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
      const offset = windowParam(q.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      if (limit === null) return refuse(res, 'VALIDATION', `\`limit\` must be an integer 1..${MAX_LIMIT}`);
      if (offset === null) return refuse(res, 'VALIDATION', '`offset` must be an integer ≥ 0');
      // ASSUMPTION:implementation-api-shapes — the records name the content, not
      // the field names (no linked DTO): `committedUnits` / `totalUnits` here,
      // `commitSha` per unit in the detail, `{ id, state }` in the `202`.
      // A collection read never fails on one file: a name that is not an id is
      // not listed (`listImplementationIds`), and a file that does not have the
      // shape (hand-edited, corrupt) is left out, so the good ones stay visible.
      // Its own `GET /:id` still answers `500 IMPLEMENTATION_FILE_INVALID`.
      const rows: ImplementationListRow[] = [];
      for (const id of listImplementationIds(deps.implementations)) {
        let file: ImplementationFile | null;
        try {
          file = readImplementationFile(deps.implementations, id);
        } catch (err) {
          if (err instanceof ImplementationFileError) continue;
          throw err;
        }
        if (!file) continue;
        const units = file.waves.flatMap((w) => w.units);
        rows.push({
          id: file.id,
          brief: { projectId: file.brief.projectId, path: file.brief.path },
          state: deps.state(file),
          committedUnits: units.filter((u) => u.status === 'committed').length,
          totalUnits: units.length,
        });
      }
      // ASSUMPTION:implementations-list-dir-ignored (dev-0018) — the view's
      // `dir-ignored` state (ui-view `implementations-list`) needs to know,
      // before any start, that the code repository ignores the directory; the
      // record names no field for it, so the body carries it beside `total`.
      const body: ImplementationsListResponse = {
        data: rows.slice(offset, offset + limit),
        total: rows.length,
        dirIgnored: await dirIgnored(deps.codeRoot, deps.implementations),
        unignoreLine: IMPLEMENTATIONS_DIR_UNIGNORE_LINE,
        runs: await implementationRuns(deps),
      };
      res.json(body);
    } catch (err) {
      handle(err, res, next);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const id = req.params.id!;
      // An id that is not a plain file name names no implementation.
      if (!isValidImplementationId(id)) return refuse(res, IMPLEMENTATION_NOT_FOUND, `implementation '${id}' not found`);
      const file = readImplementationFile(deps.implementations, id);
      if (!file) return refuse(res, IMPLEMENTATION_NOT_FOUND, `implementation '${id}' not found`);
      const shas = await unitCommitShas(deps.codeRoot, file.id);
      const state = deps.state(file);
      const detail: ImplementationDetail = {
        ...file,
        state,
        waves: file.waves.map((w) => ({
          ...w,
          units: w.units.map((u) => ({ ...u, commitSha: u.status === 'committed' ? (shas.get(u.id) ?? null) : null })),
        })),
      };
      // 2.1.109 (endpoint `get-api-implementations-id`): an implementation that
      // is not running carries its final report.
      if (state !== 'running') {
        detail.report = deps.report
          ? deps.report(file, state, shas)
          : implementationReport(file, { state }, reportCommits(file, shas));
      }
      res.json({ data: detail });
    } catch (err) {
      handle(err, res, next);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const input = startInput(req.body);
      if (typeof input === 'string') return refuse(res, 'VALIDATION', input);
      // A resume of an id that is not a plain file name: no such implementation.
      if ('id' in input && !isValidImplementationId(input.id)) {
        return refuse(res, IMPLEMENTATION_NOT_FOUND, `implementation '${input.id}' not found`);
      }
      const { id } = await deps.start(input);
      // The state at the moment of the order: the run already holds the lock.
      const file = readImplementationFile(deps.implementations, id);
      const body: ImplementationStartResponse = { id, state: file ? deps.state(file) : 'running' };
      res.status(202).json({ data: body });
    } catch (err) {
      handle(err, res, next);
    }
  });

  router.use(errorHandler);
  return router;
}

/** The Runs beside the rows; a failure of the whole read leaves the Runs out, never the list. */
async function implementationRuns(deps: ImplementationsRouterDeps): Promise<ImplementationRunRow[]> {
  if (!deps.runs) return [];
  try {
    return await deps.runs();
  } catch {
    return [];
  }
}

/** `git check-ignore` over the root's directory; a code root git cannot read is not "ignored" (the start says why). */
async function dirIgnored(codeRoot: string, implementations: ImplementationsRoot): Promise<boolean> {
  try {
    return await implementationsDirIgnored(codeRoot, implementations);
  } catch {
    return false;
  }
}

/** The body of `POST /`, or the reason it is malformed (`400 VALIDATION`). */
function startInput(raw: unknown): StartImplementationInput | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'the body must be an object: `{ brief }`, `{ id }` or `{ id, answer }`';
  const body = raw as Record<string, unknown>;
  const hasBrief = body.brief !== undefined;
  const hasId = body.id !== undefined;
  if (hasBrief === hasId) return 'give exactly one of `brief` (a new implementation) and `id` (a resume)';
  if (hasBrief) {
    if (body.answer !== undefined) return '`answer` goes with `id` (a resume), not with `brief`';
    const brief = body.brief as Record<string, unknown> | null;
    if (!brief || typeof brief !== 'object' || Array.isArray(brief)) return '`brief` must be `{ projectId, path }`';
    if (typeof brief.projectId !== 'string' || brief.projectId === '') return '`brief.projectId` must be a non-empty string';
    if (typeof brief.path !== 'string' || brief.path === '') return '`brief.path` must be a non-empty string';
    if (body.new !== undefined && typeof body.new !== 'boolean') return '`new` must be a boolean';
    return { brief: { projectId: brief.projectId, path: brief.path }, ...(body.new === true ? { new: true } : {}) };
  }
  if (typeof body.id !== 'string' || body.id === '') return '`id` must be a non-empty string';
  if (body.new !== undefined) return '`new` goes with `brief` (a new implementation), not with `id`';
  if (body.answer !== undefined && (typeof body.answer !== 'string' || body.answer.trim() === '')) {
    return '`answer` must be a non-empty string';
  }
  return { id: body.id, ...(typeof body.answer === 'string' ? { answer: body.answer } : {}) };
}

/** `undefined`/`''` → the default; a value outside `[min, max]` or not an integer → `null`. */
function windowParam(raw: unknown, fallback: number, min: number, max: number): number | null {
  if (raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

function refuse(res: Response, code: string, message: string, hint?: string) {
  return res
    .status(IMPLEMENTATION_STATUS_FOR_CODE[code] ?? httpStatusForCode(code))
    .json({ error: { code, message, ...(hint ? { hint } : {}) } });
}

function handle(err: unknown, res: Response, next: (err: unknown) => void) {
  // The id-addressed paths refuse a bad id themselves (404). One that reaches
  // here was not given by the client, so it is not a "not found": it is a
  // failure of the server, under its own code (a start refuses a brief whose
  // file name is not an id earlier, `BRIEF_FILE_NAME_INVALID`).
  if (err instanceof ImplementationFileError || err instanceof ImplementationIdError) {
    return res.status(500).json({ error: { code: err.code, message: err.message } });
  }
  if (err instanceof DomainError && IMPLEMENTATION_STATUS_FOR_CODE[err.code] !== undefined) {
    return refuse(res, err.code, err.message, err.hint);
  }
  next(err);
}
