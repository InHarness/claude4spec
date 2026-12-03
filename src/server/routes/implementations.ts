import { Router, type Response } from 'express';
import { DomainError } from '../services/tags.js';
import { httpStatusForCode } from '../operations/error-codes.js';
import { errorHandler } from './errors.js';
import {
  ImplementationFileError,
  ImplementationIdError,
  implementationFileState,
  isValidImplementationId,
  listImplementationIds,
  readImplementationFile,
  type ImplementationsRoot,
} from '../implementations/implementations-root.js';
import { implementationsDirIgnored, IMPLEMENTATIONS_DIR_UNIGNORE_LINE, unitCommitShas } from '../implementations/code-git.js';
import { BRIEF_IMPLEMENTATION_WORKFLOW_NAME } from '../implementations/workflow.js';
import {
  implementationReport,
  reportCommits,
  type ImplementationDetail,
  type ImplementationFile,
  type ImplementationListRow,
  type ImplementationRunRow,
  type ImplementationsListResponse,
} from '../../shared/implementations.js';

/**
 * 2.1.103 — M65 (Brief Implementation), API (L4 `yll3aauz`): the module's own
 * router, `/api/implementations` (behind the project prefix), mounted only
 * where M65 is mounted — a Codebase project with the `code-write` capability.
 *
 * 2.1.115: the brief implementation is a run of the workflow
 * `brief-implementation` in the M66 engine (`../implementations/workflow.ts`);
 * the module's own loop is gone. Until the module's own surface is removed,
 * this router only READS what an earlier version left in the root of the
 * `implementations` kind:
 *
 *  - `GET /` — the implementation files, each with the state as seen from the
 *    file (nothing runs them any more: `waiting`, `done` or `interrupted`) and
 *    its unit counts; beside them `runs` — the Runs implementing briefs of this
 *    project ({@link ImplementationsRouterDeps.runs}).
 *  - `GET /:id` — the file, its state, the sha of every `committed` unit found
 *    in history by the trailers `C4s-Implementation` + `C4s-Unit`, and the
 *    final report.
 *  - `POST /` — a start or a resume of the module's own loop: refused with
 *    `410 IMPLEMENTATION_LOOP_REMOVED`, the hint naming the workflow run that
 *    implements a brief now.
 */
export interface ImplementationsRouterDeps {
  /** The code root — the `sources` root's directory; where git runs (commit shas, `check-ignore`). */
  codeRoot: string;
  /** 2.1.107 — the root of the `implementations` kind: where the implementation files are read. */
  implementations: ImplementationsRoot;
  /**
   * 2.1.109 (endpoint `get-api-implementations`, M65 `4e4yjrq8`) — the Runs
   * implementing briefs whose project is this project, each with its state.
   * It never refuses. Absent (no Runs in this process): `[]`.
   */
  runs?: () => Promise<ImplementationRunRow[]>;
}

/** 2.1.115 — the refusal of a start or resume of the module's own loop, which is gone. */
export const IMPLEMENTATION_LOOP_REMOVED = 'IMPLEMENTATION_LOOP_REMOVED';

/** The statuses of the router's own refusals. */
export const IMPLEMENTATION_STATUS_FOR_CODE: Readonly<Record<string, number>> = Object.freeze({
  [IMPLEMENTATION_LOOP_REMOVED]: 410,
  IMPLEMENTATION_NOT_FOUND: 404,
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
      // A collection read never fails on one file: a file that does not have
      // the shape is left out, so the good ones stay visible.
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
          state: implementationFileState(file),
          committedUnits: units.filter((u) => u.status === 'committed').length,
          totalUnits: units.length,
        });
      }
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
      if (!isValidImplementationId(id)) return refuse(res, 'IMPLEMENTATION_NOT_FOUND', `implementation '${id}' not found`);
      const file = readImplementationFile(deps.implementations, id);
      if (!file) return refuse(res, 'IMPLEMENTATION_NOT_FOUND', `implementation '${id}' not found`);
      const shas = await unitCommitShas(deps.codeRoot, file.id);
      const state = implementationFileState(file);
      const detail: ImplementationDetail = {
        ...file,
        state,
        waves: file.waves.map((w) => ({
          ...w,
          units: w.units.map((u) => ({ ...u, commitSha: u.status === 'committed' ? (shas.get(u.id) ?? null) : null })),
        })),
        report: implementationReport(file, { state }, reportCommits(file, shas)),
      };
      res.json({ data: detail });
    } catch (err) {
      handle(err, res, next);
    }
  });

  router.post('/', (_req, res) => {
    return refuse(
      res,
      IMPLEMENTATION_LOOP_REMOVED,
      'the brief implementation loop of this module is gone: a brief is implemented by a run of the workflow `brief-implementation`',
      `start it with \`c4s run-workflow ${BRIEF_IMPLEMENTATION_WORKFLOW_NAME} --input-project <spec project> <brief path>\``,
    );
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

/** `git check-ignore` over the root's directory; a code root git cannot read is not "ignored". */
async function dirIgnored(codeRoot: string, implementations: ImplementationsRoot): Promise<boolean> {
  try {
    return await implementationsDirIgnored(codeRoot, implementations);
  } catch {
    return false;
  }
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
  // An id that reaches here was not given by the client: a failure of the server, under its own code.
  if (err instanceof ImplementationFileError || err instanceof ImplementationIdError) {
    return res.status(500).json({ error: { code: err.code, message: err.message } });
  }
  if (err instanceof DomainError && IMPLEMENTATION_STATUS_FOR_CODE[err.code] !== undefined) {
    return refuse(res, err.code, err.message, err.hint);
  }
  next(err);
}
