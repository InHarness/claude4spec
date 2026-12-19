import type { ErrorRequestHandler } from 'express';
import { DomainError } from '../services/tags.js';
import { ConflictError } from '../services/brief.js';
import { BriefFsError } from '../../core/briefs/types.js';
import { isDiscoveryError } from '../discovery/errors.js';
import { STATUS_FOR_CODE, STATUS_FOR_DISCOVERY_CODE, httpStatusForCode } from '../operations/error-codes.js';
import { refusalBehind } from '../fs/multi-file-operation.js';
import { RunnerHostError, type RunnerHostErrorCode } from '../runner-hosts/host-input.js';

/** 2.1.62 (M54 L4): a refused runner-host write — a malformed input, an unknown `id`, a duplicate `url`. */
const STATUS_FOR_RUNNER_HOST_CODE: Record<RunnerHostErrorCode, number> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  RUNNER_HOST_DUPLICATE: 409,
};

/**
 * The status for a `DomainError`'s code: this channel's own table first, the
 * shared resolver second.
 *
 * Not simply `httpStatusForCode`, and the difference is the class dispatch this
 * file documents above. That function prefers the DISCOVERY table, which is
 * right for a code arriving from the core and wrong here: `SECTION_NOT_FOUND` is
 * 404 when the core cannot address a section and 400 when a domain write is
 * malformed about one, and handing this branch to the shared resolver would
 * collapse the two into 404.
 *
 * The bug it does fix: `STATUS_FOR_CODE[code] ?? 400` alone flattened every code
 * that lives ONLY in the discovery table — `ENTITY_NOT_FOUND`, `PAGE_NOT_FOUND`,
 * `INVALID_TYPE`, `INDEX_STALE`, `INDEX_NOT_MATERIALIZED` — to 400, while
 * the same code raised through `entities-router`'s tool proxy answered 404/409/503.
 * Two renderings of one code is what the shared table exists to prevent. And a
 * `DomainError('INTERNAL')` — what `decodeToolFailure` yields for a crashed plugin
 * handler — reported a server fault as a malformed request.
 */
function statusForDomainCode(code: string): number {
  return STATUS_FOR_CODE[code] ?? httpStatusForCode(code);
}

/**
 * The `rest` rendering of the operation catalog's error taxonomy.
 *
 * 0.2.13 — the two status tables moved to `operations/error-codes.ts`. They used
 * to live here, which read as "REST owns these codes"; it never did. A code is
 * declared once by the catalog and MAPPED by each channel — REST onto a status,
 * CLI onto an exit code, MCP into the tool envelope. Nothing about the HTTP
 * behaviour changed with the move; this file is still the only place that turns
 * a thrown error into a response.
 *
 * Dispatch is by error CLASS, not by code, and deliberately so: `SECTION_NOT_FOUND`
 * is 404 when the discovery core fails to ADDRESS a section and 400 when a domain
 * write is malformed about one. The class is what tells those apart.
 *
 * The hint is FORWARDED rather than folded into the message. It is the half of
 * the error that says which call would have worked, and a client that wants to
 * render it differently from the message has to be able to tell them apart.
 */

/**
 * The `type` values `body-parser` stamps on its own refusals — the whole set it
 * documents, so a 413 (`entity.too.large`) and a 415 (`charset.unsupported`)
 * land on the same `400 VALIDATION` as a malformed body rather than on a 500.
 */
const BODY_PARSER_TYPES = new Set([
  'entity.parse.failed',
  'entity.verify.failed',
  'entity.too.large',
  'request.aborted',
  'request.size.invalid',
  'parameters.too.many',
  'charset.unsupported',
  'encoding.unsupported',
]);

export const errorHandler: ErrorRequestHandler = (thrown, _req, res, next) => {
  // A streaming response (e.g. the external-skills ZIP download) can error
  // after headers/bytes are already on the wire — setting a status/body at
  // that point throws ERR_HTTP_HEADERS_SENT. Delegating to Express's built-in
  // final handler is the documented pattern: it detects headersSent and just
  // destroys the socket instead of trying to write a response.
  if (res.headersSent) {
    return next(thrown);
  }
  // 2.1.57 (M42) — a refusal raised inside a multi-file operation that rolled
  // back cleanly answers as the refusal, not as the operation's wrapper.
  const err = refusalBehind(thrown);
  if (err instanceof ConflictError) {
    return res.status(409).json({
      error: { code: err.code, message: err.message },
      currentHash: err.currentHash,
      ...(err.currentContent !== undefined ? { currentContent: err.currentContent } : {}),
    });
  }
  if (err instanceof RunnerHostError) {
    // The message names the broken rule, never the token (`qc6t2y7m`).
    return res.status(STATUS_FOR_RUNNER_HOST_CODE[err.code]).json({ error: { code: err.code, message: err.message } });
  }
  if (isDiscoveryError(err)) {
    return res
      .status(STATUS_FOR_DISCOVERY_CODE[err.code] ?? 400)
      .json({ error: { code: err.code, message: err.message, hint: err.hint } });
  }
  /**
   * 0.2.13 — `POST /api/patches` runs the same core writer the CLI used to run
   * in its own process (`core/briefs/create-patch.ts`), so its refusals now have
   * to reach an HTTP client. Mapped here rather than translated at the route:
   * the route would have had to invent a second vocabulary for the same three
   * outcomes, which is exactly the drift this release exists to remove.
   * `INVALID_ARGS` is the core's name for what REST calls `VALIDATION`.
   */
  if (err instanceof BriefFsError) {
    const code = err.code === 'INVALID_ARGS' ? 'VALIDATION' : err.code;
    return res
      .status(statusForDomainCode(code))
      .json({ error: { code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) } });
  }
  if (err instanceof DomainError) {
    const status = statusForDomainCode(err.code);
    // `details` is forwarded on the same terms as `hint`: structurally typed, so
    // a refusal that carries one (today `ANCHOR_LOSS`, with the anchors it would
    // break and who cites them) does not need a route of its own to render it.
    const details = (err as DomainError & { details?: unknown }).details;
    // 2.1.47 — `recovery` the same way: the repair context a refusal carries
    // (today `ACCEPT_ABORT_FAILED`, `kind: 'merge-abort-failed'`).
    const recovery = (err as DomainError & { recovery?: unknown }).recovery;
    return res.status(status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.hint ? { hint: err.hint } : {}),
        // 2.2.8 (M77 `3wkpfj2n`) — an object too: `ACCESS_DENIED` carries
        // `{ level, cell, target, hint }`.
        ...(Array.isArray(details) || (details && typeof details === 'object') ? { details } : {}),
        ...(recovery && typeof recovery === 'object' ? { recovery } : {}),
      },
    });
  }
  /**
   * 0.2.106 (M49) — a client error raised by middleware rather than a route:
   * `express.json` answering a malformed or oversized body carries its own
   * `status` (400/413/415). It is the caller's request that is wrong, so it maps
   * onto the layer's `400 VALIDATION` — the closed status set has no 413/415.
   *
   * Matched by body-parser's `type`, NOT by `status` alone. Any error carrying a
   * numeric 4xx would also catch `RemoteRequestError`, which stores the REMOTE
   * peer's status: a rate-limited upstream (429) would then be rendered to the
   * user as "your request is malformed". A relay's status is not this
   * caller's fault, and it must keep falling through to the 500 branch below,
   * which is also the only one that logs.
   */
  const parserType = (err as { type?: unknown } | null)?.type;
  if (typeof parserType === 'string' && BODY_PARSER_TYPES.has(parserType)) {
    return res.status(400).json({ error: { code: 'VALIDATION', message: (err as Error).message } });
  }
  console.error(err);
  // 2.1.47 — `gitSync` forwarded structurally, like `recovery` above: a failure
  // past the acceptance's point of no return (`AcceptedReleaseCommittedError`)
  // still landed its release commit, and the client must know whether HEAD moved.
  const gitSync = (err as { gitSync?: unknown } | null)?.gitSync;
  res.status(500).json({
    error: {
      code: 'INTERNAL',
      message: (err as Error).message,
      ...(gitSync && typeof gitSync === 'object' ? { gitSync } : {}),
    },
  });
};
