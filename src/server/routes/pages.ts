import { Router, type Request, type Response } from 'express';
import type { PagesService } from '../services/pages.js';
import type { SelfWriteMarker } from '../fs/sources.js';
import {
  createPage,
  deletePage,
  movePage,
  updatePage,
  type PageDiffDeps,
  type SectionWriteDeps,
  type TextEdit,
} from '../services/page-write.js';
import type { FileVersionService } from '../services/file-version.js';
import type { FacadeRoot } from '../../shared/types.js';
import type { DiscoveryCore } from '../discovery/types.js';
import { DomainError } from '../services/tags.js';
import { errorHandler } from './errors.js';
import { nonNegativeInt, positiveInt } from './query-params.js';

/** 0.1.96: per-root runtime resolved from the `:rootId` path segment. */
export interface PageRootRuntime {
  root: FacadeRoot;
  pages: PagesService;
  writer: SelfWriteMarker | null;
  /** The `file_version` axis a write reads its reported `version` back from. */
  versions?: FileVersionService | null;
}

/**
 * 0.1.96: pages router is mounted at `/pages/:rootId`. Each handler resolves the
 * target root's runtime via `resolveRoot(req.params.rootId)`; a root without a
 * facade or outside the registry → 404 ROOT_NOT_FOUND (no fallback). The `file_version` store is shared across
 * roots and keyed by (rootId, path).
 */
/**
 * 0.2.13 (tier C) — `search_pages`, the CROSS-ROOT one.
 *
 * It gets a router of its own because the operation's scope is the project, not
 * a root: `rootId` is an optional NARROWING, and there is no root id to put in
 * the path when the caller omits it. Mounted at `/pages`, **ahead of**
 * `/pages/:rootId`, so `/api/pages/search` matches here; anything else falls
 * through to the per-root router. Register it the other way round and `search`
 * is read as a root id and answers `ROOT_NOT_FOUND` — the same trap
 * `/pages/:rootId/search` already carries inside its own router.
 *
 * Distinct from that per-root `/search`, which stays what it is: a `q`-only file
 * scan shaped for the UI. This one is the catalog operation — `regex`, the
 * `count`/`map`/`hits` ladder, the three cost valves, paging, and an anchor on
 * every hit that falls inside an indexed section.
 */
export function crossRootPagesRouter(discovery: DiscoveryCore): Router {
  const router = Router();

  router.get('/search', async (req, res, next) => {
    try {
      const query = typeof req.query.q === 'string' && req.query.q !== '' ? req.query.q : undefined;
      const regex =
        typeof req.query.regex === 'string' && req.query.regex !== '' ? req.query.regex : undefined;
      const rootId = typeof req.query.rootId === 'string' && req.query.rootId !== '' ? req.query.rootId : undefined;
      /*
       * 0.2.40 — `pages` is no longer a mode. An unreadable value is still
       * DROPPED rather than substituted: the transport inventing a default is
       * how two channels end up disagreeing about what "no mode" means, and the
       * core owns that answer (it is now `map`).
       */
      const mode =
        req.query.mode === 'hits' || req.query.mode === 'map' || req.query.mode === 'count'
          ? req.query.mode
          : undefined;
      const str = (raw: unknown): string | undefined =>
        typeof raw === 'string' && raw !== '' ? raw : undefined;
      const anchors = str(req.query.anchors)?.split(',').filter(Boolean);
      res.json(
        await discovery.searchPages({
          ...(query !== undefined ? { query } : {}),
          ...(regex !== undefined ? { regex } : {}),
          ...(rootId !== undefined ? { rootId } : {}),
          ...(mode !== undefined ? { mode } : {}),
          ...(str(req.query.pathInclude) !== undefined ? { pathInclude: str(req.query.pathInclude) } : {}),
          ...(str(req.query.pathExclude) !== undefined ? { pathExclude: str(req.query.pathExclude) } : {}),
          ...(anchors && anchors.length > 0 ? { anchors } : {}),
          ...(nonNegativeInt(req.query.context) !== undefined ? { context: nonNegativeInt(req.query.context) } : {}),
          ...(positiveInt(req.query.limit) !== undefined ? { limit: positiveInt(req.query.limit) } : {}),
          ...(nonNegativeInt(req.query.offset) !== undefined ? { offset: nonNegativeInt(req.query.offset) } : {}),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}

export function pagesRouter(
  resolveRoot: (rootId: string) => PageRootRuntime | undefined,
  pageVersions: FileVersionService | null,
  discovery: DiscoveryCore,
  /**
   * 0.2.13 review fix: the ids that DO exist, for the refusal below. Optional so
   * the hand-rolled test rigs keep compiling; a real project always passes it.
   */
  rootIds: () => string[] = () => [],
  /**
   * 0.2.37: the section-side deps the DIFFERENTIAL branch of `update_page`
   * needs for its `ANCHOR_LOSS` guard — the very same object `page-tools` is
   * built from, so the two channels ask the same question of the same index.
   *
   * Optional for the reason `sectionsRouter`'s is: the hand-rolled rigs that
   * mount this router for its read routes have no discovery core to hand over.
   * Absent, the guard degrades to report-only rather than lying about who cites
   * what.
   */
  writeDeps?: SectionWriteDeps,
): Router {
  // mergeParams so the mount-level `:rootId` is visible inside this router.
  const router = Router({ mergeParams: true });

  const resolve = (req: Request, res: Response): PageRootRuntime | null => {
    const rootId = (req.params as Record<string, string>).rootId ?? '';
    const rt = resolveRoot(rootId);
    if (!rt) {
      /**
       * The refusal carries the roots that DO exist.
       *
       * Before the CLI moved server-side this refusal came from the core
       * (`PageSource.service()` → `invalidArgument('unknown rootId …', 'roots in
       * this project: …')`), so `c4s list-pages --root-id typo` printed the
       * list. This short-circuits ahead of the core, and the first version of it
       * answered a bare message — turning a one-keystroke mistake into a dead
       * end on the surface whose whole job is to be navigable. The catalog's own
       * contract says a NOT_FOUND carries its alternatives.
       *
       * 2.1.9 — only the roots WITH A FACADE resolve here (kinds whose
       * `sidebar` is not `hidden`), for reads and writes alike, so a root
       * without one (`plans`, `briefs`, …) or outside the registry gets this
       * very refusal, and the list names only roots with a facade.
       *
       * 2.1.14 — this is the REST rendering of the core's refusal (M02
       * `l4rootseg`; since 2.1.53 the CLI's page reads bypass it and get the
       * core's `INVALID_ARGUMENT` over the MCP mount): an
       * unknown root and a system root get the identical `ROOT_NOT_FOUND`,
       * `message` "root '<id>' not found", the roots in `hint`. The core itself
       * keeps `INVALID_ARGUMENT` (list in `message`) for MCP and in-process
       * callers. ASSUMPTION:m11r-dev-0002 — the list is the facade roots M02
       * resolves here (`skills` included), not only `kind: pages`.
       */
      const known = rootIds();
      res.status(404).json({
        error: {
          code: 'ROOT_NOT_FOUND',
          message: `root '${rootId}' not found`,
          ...(known.length ? { hint: `roots in this project: ${known.join(', ')}` } : {}),
        },
      });
      return null;
    }
    return rt;
  };

  router.get('/', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      res.json({ tree: await rt.pages.listTree() });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 0.2.13 (tier C) — the `rest` rendering of `list_pages`.
   *
   * Sibling of `GET /` rather than a replacement for it: that one answers the
   * TREE the sidebar renders, this one the core's flat, paged listing with
   * `prefix`/`sort` and a `total`/`hasMore` envelope. Both are `list_pages`
   * projections; the difference is a `view`, and giving it its own segment keeps
   * the UI's shape frozen while the catalog operation gets its own.
   *
   * Static segment, declared ahead of the read wildcard — a page literally named
   * `list` must not be able to shadow it.
   */
  router.get('/list', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const prefix = typeof req.query.prefix === 'string' && req.query.prefix !== '' ? req.query.prefix : undefined;
      const sort = req.query.sort === 'modified' ? 'modified' : req.query.sort === 'path' ? 'path' : undefined;
      res.json(
        await discovery.listPages({
          rootId: rt.root.id,
          ...(prefix !== undefined ? { prefix } : {}),
          ...(sort !== undefined ? { sort } : {}),
          ...(positiveInt(req.query.limit) !== undefined ? { limit: positiveInt(req.query.limit) } : {}),
          ...(nonNegativeInt(req.query.offset) !== undefined ? { offset: nonNegativeInt(req.query.offset) } : {}),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  /**
   * 0.2.13 (tier C) — the `rest` rendering of `get_page`.
   *
   * The read wildcard below is not it, and the difference is not cosmetic. That
   * one answers `PagesService.read` — the editor's payload — with a bare
   * `{ error: 'not found' }` for a missing page. This answers the core: the page
   * as structure, and a `PAGE_NOT_FOUND` carrying the repair path. 2.1.8: no
   * line window — a cut read resumes through outline + sections.
   *
   * The path is a QUERY parameter, not a wildcard segment. A page path contains
   * slashes and may collide with any static segment this router adds later; put
   * it in the query and the operation's route can never be shadowed by a page
   * whose name happens to match.
   */
  router.get('/get', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const pagePath = typeof req.query.path === 'string' ? req.query.path : '';
      if (!pagePath) throw new DomainError('VALIDATION', 'path query param required');
      // 2.1.8: a leftover `?range=` is forwarded so the core refuses it — the
      // same refusal MCP and in-process callers get. (`c4s get-page --range` never
      // gets here: since 2.1.53 the CLI forwards it to the core over the MCP mount.)
      res.json(
        await discovery.getPage({
          rootId: rt.root.id,
          path: pagePath,
          ...(req.query.range !== undefined ? { range: req.query.range } : {}),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  /**
   * 0.2.59 — the transport `c4s get-page-outline` delegated to until 2.1.53, when
   * the command moved to the operation by name over the MCP mount.
   *
   * It lives in the PAGE family, not under `/sections`, and that is the operation's
   * identity showing through: an outline is keyed by one page — `(rootId, path)` —
   * so it belongs beside `/get` and `/list`, which key the same way. `/api/sections`
   * keys nothing (it is a flat global listing feeding the editor's autocomplete) and
   * `/api/sections/:anchor` keys an anchor; neither is the address of a page.
   *
   * The catalog declares this operation `rest: n/a`, and the two statements are in
   * tension. The recorded reason for the cell is about `GET /api/sections` NOT being
   * a rendering of the outline — which is true, and says nothing about whether some
   * other route may be. Meanwhile L3 makes the CLI a REST client and M11 makes every
   * catalog command server-delegating, so the command cannot reach the core without a
   * route. The specification carries no sentence reconciling those, so the gap is
   * filed as a patch; this route is the reading that leaves the CLI working.
   *
   * `path` is a QUERY parameter for the same reason `/get`'s is: a page path contains
   * slashes and would otherwise be shadowed by, or shadow, a static segment.
   */
  router.get('/outline', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const pagePath = typeof req.query.path === 'string' ? req.query.path : '';
      if (!pagePath) throw new DomainError('VALIDATION', 'path query param required');
      res.json(await discovery.getPageOutline({ rootId: rt.root.id, path: pagePath }));
    } catch (err) {
      next(err);
    }
  });

  /**
   * Text search over page content (query param `q`) — a FILE SCAN, not an index.
   *
   * There is no full-text index of page content anywhere in this system: no FTS
   * table, no derived structure holding the text. Every call rereads the
   * markdown of this root, line by line, with no cache between calls. Cost grows
   * linearly with the number and size of pages, and narrowing the scope (the
   * root, which is already in the path here) is the only input-side lever on it.
   *
   * Agent-facing search semantics — regex, `hits`/`pages`/`count` modes,
   * pagination — belong to the M39 core operation `search_pages`. This endpoint
   * is the HTTP surface for the UI, not the MCP tool's contract, which is why
   * the two have different shapes and why this one is not the place to add
   * modes.
   */
  router.get('/search', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const limit = Number(req.query.limit) || 50;
      const hits = await rt.pages.search(q, limit);
      res.json({ hits });
    } catch (err) {
      next(err);
    }
  });

  // 0.1.96: explicit create (CreatePageRequest { path, title?, content? } →
  // CreatePageResponse { rootId, path, hash, version, anchors }). See
  // the `clarification` patch — the body shape was not enumerated in the brief.
  //
  // 0.2.26: `title` joined the body, and an omitted `content` now yields the
  // default template (frontmatter with `title`) rather than a zero-byte file.
  // The rule lives in `createPage`, so MCP and CLI got it at the same moment.
  //
  // 0.2.13 (tier C-3): the contract itself moved to `services/page-write.ts`.
  // This handler is now what the catalog says a channel is — an adapter that
  // parses a wire format, calls the owning function and maps the result back.
  // `PAGE_EXISTS` travels as a `DomainError` through the shared `errorHandler`,
  // which is why the hand-rolled 409 is gone rather than merely moved.
  router.post('/', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const body = (req.body ?? {}) as { path?: string; title?: string; content?: string };
      const { content: _settled, ...result } = await createPage(
        rt,
        {
          path: typeof body.path === 'string' ? body.path : '',
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          ...(body.content !== undefined ? { content: body.content } : {}),
        },
        'user',
      );
      // 2.1.23 — `CreatePageResponse` in the L4 `{ data }` envelope; the page
      // content is not echoed. 2.1.26: the `create_page` tool answers the settled
      // file beside these fields; this rendering's DTO does not carry it.
      // ASSUMPTION:dev-2604
      res.status(201).json({ data: result });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 0.2.78 — the `rest` rendering of `move_page`.
   *
   * BOTH paths travel in the BODY, which is unusual enough to state the reason:
   * this family addresses files with a splat (`/api/pages/:rootId/*`), so a verb
   * glued after it would be indistinguishable from a page. `…/foo.md/move` is a
   * perfectly legal address for a page called `move` inside a directory called
   * `foo.md`, and no amount of route ordering can tell the two apart — the URL
   * simply does not carry the difference. So the verb goes on the ROOT
   * COLLECTION, the same shape `GET /search` already uses, and the operands go
   * where a POST body puts them.
   *
   * `POST` rather than `PUT` or `PATCH`: a move is an ACT. It does not declare a
   * target state (`PUT`) and it does not modify content (`PATCH`) — it never
   * touches the bytes at all. And it is not idempotent: replay it and the source
   * is gone, which is `NOT_FOUND`, the `delete` class of behaviour.
   *
   * Registered above the `/*` wildcards for the reason every static segment in
   * this file is — registration order is the contract that keeps `move` from
   * being read as a page path.
   */
  router.post('/move', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const body = (req.body ?? {}) as { from?: string; to?: string; expectedHash?: string };
      /**
       * The three fields are coerced, not validated. `movePage` requires all of
       * them — `expectedHash` because a move never READS the content it
       * relocates, so without it a caller could move a file it has never seen on
       * the strength of a path alone. Checking it here TOO would be a second
       * copy of a rule, and the one that drifts is the one nobody is looking at.
       */
      res.json(
        await movePage(
          rt,
          rt.root.id,
          {
            from: typeof body.from === 'string' ? body.from : '',
            to: typeof body.to === 'string' ? body.to : '',
            expectedHash: typeof body.expectedHash === 'string' ? body.expectedHash : '',
          },
          'user',
          writeDeps?.propagateRename,
          rootIds,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/*', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const relPath = (req.params as Record<string, string>)[0];
      if (!relPath) return res.status(400).json({ error: 'missing path' });
      // M17: page version history — `GET /api/pages/:rootId/<path>?versions=true`.
      if (req.query.versions === 'true' && pageVersions) {
        const versions = pageVersions.listVersions(relPath, rt.root.id);
        return res.json({ path: relPath, versions });
      }
      // M17: page version detail — `?versionDetail=N`.
      if (req.query.versionDetail != null && pageVersions) {
        const version = Number(req.query.versionDetail);
        if (!Number.isFinite(version) || version <= 0) {
          return res.status(400).json({ error: 'invalid versionDetail' });
        }
        const detail = pageVersions.getVersion(relPath, version, rt.root.id);
        if (!detail) return res.status(404).json({ error: 'version not found' });
        return res.json(detail);
      }
      if (!(await rt.pages.exists(relPath))) return res.status(404).json({ error: 'not found' });
      // 2.1.6 — DTO `page-detail`: the raw file + its hash for the editor (M02's own read).
      res.json(await rt.pages.readDetail(relPath));
    } catch (err) {
      next(err);
    }
  });

  router.put('/*', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const relPath = (req.params as Record<string, string>)[0];
      if (!relPath) return res.status(400).json({ error: 'missing path' });
      /**
       * 2.1.14 — the route renders `update_page`'s literal mode: `body` plus an
       * optional `frontmatter` that replaces the page's frontmatter wholesale.
       * Create-or-replace: a page missing under `(rootId, relPath)` is created,
       * not refused. A request without `body` (the old `content` included)
       * reaches the core as "neither mode" and is INVALID_ARGUMENT.
       */
      const body = (req.body ?? {}) as {
        body?: string;
        frontmatter?: Record<string, unknown>;
        /**
         * M02 m02octconc: required sha256 hex of the full file content known to
         * the client. Forwarded verbatim so the core answers every refusal:
         * absent → INVALID_ARGUMENT, mismatch → 409 PAGE_CONFLICT.
         */
        expectedHash?: string;
      };
      res.json(
        await updatePage(
          rt,
          {
            path: relPath,
            body: body.body as string,
            ...(body.frontmatter !== undefined ? { frontmatter: body.frontmatter } : {}),
            ...(body.expectedHash !== undefined ? { expectedHash: body.expectedHash } : {}),
          },
          'user',
          /**
           * 2.1.6 — the editor's save stays report-only: no referent lookup, so
           * it cannot answer ANCHOR_LOSS, but it does report `droppedAnchors`
           * (2.1.8: on every page root — each one has a section index).
           * ASSUMPTION:m02u-dev-0002 — kept report-only (and without `dropAnchors`)
           * although the literal-mode ANCHOR_LOSS criteria also name this route.
           */
          {},
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  /**
   * 0.2.37 — `PATCH`, the DIFFERENTIAL rendering of `update_page`, on the same
   * path as the `PUT` above.
   *
   * Two REST routes for one catalog operation, which the L3 rule now allows
   * exactly here: the two input modes have disjoint HTTP semantics — `PUT` sets
   * a target state, `PATCH` modifies an existing one — and both call the SAME
   * core function and answer the same shape. It is one entity in two
   * renderings, not two operations, and the moment either handler decides
   * something the other does not, that claim stops being true.
   */
  router.patch('/*', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const relPath = (req.params as Record<string, string>)[0];
      if (!relPath) return res.status(400).json({ error: 'missing path' });
      const body = (req.body ?? {}) as {
        textEdits?: TextEdit[];
        expectedHash?: string;
        dropAnchors?: string[];
      };
      /**
       * `textEdits` is forwarded VERBATIM — present when the caller sent it,
       * absent when it did not — so the core answers every refusal rather than
       * this adapter inventing one of its own. Substituting `[]` for an absent
       * field would look harmless and would silently retire the core's "neither
       * body nor textEdits" branch, leaving an empty PATCH to be refused for the
       * shape of its array instead of for what it forgot to say.
       */
      const diffDeps: PageDiffDeps = { ...(writeDeps ?? {}) };
      res.json(
        await updatePage(
          rt,
          {
            path: relPath,
            ...(body.textEdits !== undefined ? { textEdits: body.textEdits as TextEdit[] } : {}),
            ...(body.expectedHash !== undefined ? { expectedHash: body.expectedHash } : {}),
            ...(Array.isArray(body.dropAnchors) ? { dropAnchors: body.dropAnchors } : {}),
          },
          'user',
          diffDeps,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  router.delete('/*', async (req, res, next) => {
    try {
      const rt = resolve(req, res);
      if (!rt) return;
      const relPath = (req.params as Record<string, string>)[0];
      if (!relPath) return res.status(400).json({ error: 'missing path' });
      // Optional (unlike PUT/PATCH): from the query, since a DELETE usually has
      // no body — a body is honoured too, for clients that send one.
      const expectedHash =
        typeof req.query.expectedHash === 'string'
          ? req.query.expectedHash
          : typeof req.body?.expectedHash === 'string'
            ? (req.body.expectedHash as string)
            : undefined;
      res.json(await deletePage(rt, { path: relPath, expectedHash }, 'user'));
    } catch (err) {
      next(err);
    }
  });

  /**
   * 0.2.13 (tier C) — the shared handler, replacing a local catch-all that
   * answered `500 { error: <string> }` for everything.
   *
   * The catch-all had to go for the new routes to work at all: `/get` refuses a
   * malformed `range` with `DomainError('VALIDATION')`, and the catch-all turned
   * that into a 500 — a caller's typo reported as a server fault, with the
   * repair path dropped.
   *
   * It is a REPLACEMENT rather than a layer above it, because the shape it
   * produced was already unreadable to the only client there is: `api-core.ts`
   * reads `body.error.message` and `body.error.code`, so a bare string yielded
   * `HTTP_ERROR` plus the status text and the real message was thrown away. Every
   * other router in the process uses this handler; this one was the exception.
   */
  router.use(errorHandler);

  return router;
}
