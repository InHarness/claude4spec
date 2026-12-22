/**
 * L4 — the `rest` rendering of four M39 core operations: `overview`,
 * `describe_types`, `resolve_identity` and `check_consistency`.
 *
 * 0.2.13 abandoned the premise that "endpoints serve the UI (React), not the
 * agent — the agent uses MCP". REST is now ONE surface with TWO consumers; where
 * their projections differ, the caller's own `select` carries the difference,
 * not a second route family. (It was the `view` parameter until 0.2.22, and
 * this sentence outlived it by two releases — see the handler below.)
 *
 * Two of these four (`check_consistency`, `resolve_identity`) had no REST
 * rendering at all before 0.2.86 — `check_consistency` was deliberately "MCP
 * only". That is what made the M39 parity claim aspirational; with these it is
 * checkable.
 *
 * 0.2.86 — this header used to name `search_entities` as the third of those,
 * and it was never served here: its route is `GET /api/entities/:type/search`
 * in `plugin-host/entities-router.ts`, next to the per-type `?search=` filter
 * it must not be confused with. The parity claim holds for the system and this
 * file was the wrong place to read it off, which is precisely the drift a
 * catalog is supposed to end — so the operation's channel row, not a comment
 * here, is the thing to trust.
 *
 * Every handler here is thin ON PURPOSE. It parses query parameters, calls the
 * owning core function, and returns what it got. It contributes NO error
 * taxonomy of its own: the core already throws `DiscoveryError` with the right
 * code AND the `hint` naming the call that would have worked, and
 * `routes/errors.ts` maps both. A handler that re-phrased either would be the
 * start of the next drift.
 *
 * `/_meta/*` is shared with `pluginHostRouter`, which owns the activation and
 * plugin diagnostics under the same prefix (`/_meta/entities`, `/_meta/plugins`,
 * `/_meta/plugin-commands`). The paths are disjoint, so
 * both routers mount happily. Worth keeping straight: `/_meta/entities` reports
 * the project's `PluginPartition` (DTO `entity-partition-response`: `plugins`
 * { active, disabled, filtered, unknown } and `types` { active, inactive }),
 * while `/_meta/types` below introspects SCHEMAS. Neither is a substitute for the other.
 */

import { Router } from 'express';
import type { DiscoveryCore } from '../discovery/types.js';
import { expandEmbeds } from '../../core/references/index.js';
import type { ExpansionContext } from '../../core/references/types.js';
import { DomainError } from '../services/tags.js';
import { errorHandler } from './errors.js';
import { commaList, positiveInt } from './query-params.js';

function optionalString(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() !== '' ? raw : undefined;
}

export function metaRouter(discovery: DiscoveryCore, expansion: ExpansionContext): Router {
  const router = Router();

  /**
   * The entry point to a specification: the page roots (`id`, `name`, `dir`,
   * `builtin`, `pageCount` — 2.1.8: no per-root flags), the active entity
   * types with counts and `payloadVersion`, the tag count, and the claude4spec
   * version. One call that answers "what is in here".
   */
  router.get('/overview', async (_req, res, next) => {
    try {
      res.json(await discovery.overview());
    } catch (err) {
      next(err);
    }
  });

  /**
   * Schemas of the active entity types. `?type=` is singular on the wire and
   * plural (`types[]`) in the core — the wire spelling matches how it is asked
   * ("describe THIS type"), and the core keeps the batch shape it needs.
   *
   * A type deactivated through `config.entities` answers `INVALID_TYPE` with the
   * active list attached — never a fallback to a generic schema, which would
   * make a deactivated type look half-alive. The core enforces that
   * (`ops/meta.ts`), not this handler.
   */
  router.get('/types', (req, res, next) => {
    try {
      // 0.2.24 — `?view=` is gone from here too. The core stopped reading it in
      // 0.2.22 and this handler kept forwarding it through an `as never` cast,
      // which is precisely what let it compile against a type that no longer had
      // the field: the parameter was accepted, ignored, and reported as honoured.
      // The CLI has refused it outright since 0.2.23 (`commands/describe.ts`).
      const type = optionalString(req.query.type);
      res.json(discovery.describeTypes(type ? { types: [type] } : {}));
    } catch (err) {
      next(err);
    }
  });

  /**
   * Candidates for a name/slug fragment ACROSS every active type, as a
   * discriminated union — a cross-type facade over the per-type indexes, so the
   * caller does not have to know the type before asking. Pagination, sort
   * determinism and `searchedFields` come from the core.
   */
  router.get('/identities', (req, res, next) => {
    try {
      const query = optionalString(req.query.q);
      // 0.2.13 (tier C) — `?types=` narrows the sweep to a subset, which the
      // core has always taken (`ResolveIdentityInput.types`) and this route
      // dropped. The `cli` rendering has spelled it `--types` since 0.2.6, so
      // without it the two channels answered differently for the same call.
      const types = commaList(req.query.types);
      res.json(
        discovery.resolveIdentity({
          query: query ?? '',
          ...(types ? { types } : {}),
          ...(positiveInt(req.query.limit) !== undefined ? { limit: positiveInt(req.query.limit) } : {}),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  /**
   * The M19 consistency report. Read-only — it fixes nothing.
   *
   * `summary` always carries FULL counts, independently of `limit`, so a
   * truncated findings list stays visibly truncated. A report that contradicts
   * its own summary is worse than no filter at all; the core guarantees this by
   * counting before it filters or cuts.
   */
  router.get('/consistency', async (req, res, next) => {
    try {
      const severity = optionalString(req.query.severity);
      const rule = optionalString(req.query.rule);
      res.json(
        await discovery.checkConsistency({
          ...(severity === 'error' || severity === 'warning' ? { severity } : {}),
          ...(rule ? { rule } : {}),
          ...(positiveInt(req.query.limit) !== undefined ? { limit: positiveInt(req.query.limit) } : {}),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  /**
   * `c4s resolve` — NOT a catalog operation, and not an algorithm of this file.
   *
   * 2.1.9 (M11 `m11dreso`): the expansion is the M19 embed-expansion core
   * (`expandEmbeds`, `src/core/references/expand-embeds.ts`), run in the context
   * of THIS project — the `ExpansionContext` this router is handed is built from
   * the project's discovery core (`get_entities` is its entity reader), section
   * index and page-link index. The route adds nothing but the HTTP envelope: the
   * result format (`inline` | `json`) and the fate of a tag whose slug is broken
   * are the core's. The transport-side composition that used to live in
   * `serialization/resolve-page.ts` (its own tag-to-projection map and its own
   * `resolved[]` sidecar) is gone.
   *
   * It is a POST with the content in the body because the file is on the
   * CALLER'S disk. `c4s resolve <file.md>` is run against a working copy the
   * server may not be able to see — a path in a query string would resolve
   * against the wrong filesystem, silently, whenever the two differ.
   */
  router.post('/resolve-page', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as { content?: unknown; format?: unknown };
      if (typeof body.content !== 'string') {
        throw new DomainError('VALIDATION', 'content must be a string (the markdown to resolve)');
      }
      const format = body.format ?? 'inline';
      if (format !== 'inline' && format !== 'json') {
        throw new DomainError('VALIDATION', `format must be 'inline' or 'json', got '${String(format)}'`);
      }
      res.json(await expandEmbeds(body.content, expansion, { format }));
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
