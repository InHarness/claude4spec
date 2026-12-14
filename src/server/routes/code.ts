import { Router, type Response } from 'express';
import { CodeRootError } from '../code-root/code-root-reader.js';
import type { CodeRoots } from '../code-root/code-roots.js';
import { httpStatusForCode } from '../operations/error-codes.js';
import { codeLanguageOf, type CodeFileResponse } from '../../shared/code-files.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.89 (M62 `o8822o99`) — the module's own router, mounted at `/api/code`
 * (behind the project prefix) only when the project has the `code-root`
 * capability, i.e. when the registry has a root of kind `sources`.
 *
 * `GET /files` (endpoint `get-api-code-files`) is the `rest` rendering of the
 * `get_code_file` operation: query `rootId`, `path` (required), optional `ref`,
 * `startLine`, `endLine`. The window, the root boundary, the exclusions and the
 * refusals are the operation's (`CodeRootReader.getFile`); the route adds only
 * the highlighting grammar of DTO `code-file-response`.
 * 2.1.169 (M62 `bo0doz5l`): `rootId` picks one of the project's code roots;
 * one outside the roots of kind `sources` (unknown, or a root of another kind)
 * → `404 ROOT_NOT_FOUND`.
 * Refusals: binary → `415 CODE_FILE_BINARY`, excluded → `403 CODE_PATH_EXCLUDED`,
 * missing → `404 CODE_PATH_NOT_FOUND`; a malformed query → `400 INVALID_ARGUMENT`.
 * Nothing here writes.
 */
export function codeRouter(roots: Pick<CodeRoots, 'resolve'>): Router {
  const router = Router();

  router.get('/files', async (req, res, next) => {
    try {
      const q = req.query as Record<string, unknown>;
      const rootId = q.rootId;
      const filePath = q.path;
      if (typeof rootId !== 'string' || rootId === '') return refuse(res, 'INVALID_ARGUMENT', '`rootId` is required');
      if (typeof filePath !== 'string' || filePath === '') return refuse(res, 'INVALID_ARGUMENT', '`path` is required');
      if (q.ref !== undefined && typeof q.ref !== 'string') return refuse(res, 'INVALID_ARGUMENT', '`ref` must be a string');
      const reader = roots.resolve(rootId);
      const startLine = lineParam(q.startLine);
      const endLine = lineParam(q.endLine);
      if (startLine === false) return refuse(res, 'INVALID_ARGUMENT', '`startLine` must be an integer ≥ 1');
      if (endLine === false) return refuse(res, 'INVALID_ARGUMENT', '`endLine` must be an integer ≥ 1');
      const file = await reader.getFile({
        path: filePath,
        ...(typeof q.ref === 'string' && q.ref !== '' ? { ref: q.ref } : {}),
        ...(startLine !== undefined ? { startLine } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
      });
      const body: CodeFileResponse = {
        rootId: file.rootId,
        path: file.path,
        ref: file.ref,
        content: file.content,
        startLine: file.startLine,
        endLine: file.endLine,
        totalLines: file.totalLines,
        truncated: file.truncated,
        hash: file.hash,
        language: codeLanguageOf(file.path),
      };
      res.json(body);
    } catch (err) {
      if (err instanceof CodeRootError) {
        return res.status(httpStatusForCode(err.code)).json({
          error: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) },
        });
      }
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}

/** `undefined` when absent, `false` when not an integer ≥ 1. */
function lineParam(raw: unknown): number | undefined | false {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return false;
  const n = Number(raw);
  return n >= 1 ? n : false;
}

function refuse(res: Response, code: string, message: string) {
  return res.status(httpStatusForCode(code)).json({ error: { code, message } });
}
