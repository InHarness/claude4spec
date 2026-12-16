import { Router, type Request } from 'express';
import type { ReleaseService } from '../services/release.js';
import type { GitService } from '../services/git.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import {
  CURRENT_RELEASE_NAME,
  type CreateReleaseRequest,
  type CreateReleaseResponse,
} from '../../shared/entities.js';
import type { Root } from '../../shared/types.js';
import { DomainError } from '../services/tags.js';
import {
  DIFF_INCLUDE_VALUES,
  INCLUDE_VALUES,
  releaseDiffOperation,
  releaseListOperation,
  releaseShowOperation,
  resolveDiffRange,
  type ReleaseDiffParams,
  type ReleaseOperationDeps,
} from '../services/release-operations.js';
import type { IncludeFilter } from '../mcp/release-tools/types.js';

export function releasesRouter(
  releases: ReleaseService,
  ws?: WsEmitter,
  gitService?: GitService,
  /**
   * 2.1.8: the project's PAGE roots (`kind: pages`) — what a `roots`/`paths`
   * filter of `view=operation` may name. Defaults to the release service's own
   * page-root ids, so a rig that wires no registry still refuses a system root.
   */
  roots: () => ReadonlyArray<Pick<Root, 'id'>> = () => releases.pageRootIds().map((id) => ({ id })),
): Router {
  const router = Router();
  const opDeps: ReleaseOperationDeps = { releaseService: releases, roots };

  /*
   * 2.1.11 — `view=operation` answers `{ data: <operation payload> }`, the same
   * payload the MCP tool returns for the same parameters (`release_list`). Without
   * `view` the route keeps its UI projection, and an operation parameter there is
   * a 400 rather than a silent fall-back to the default projection.
   */
  router.get('/', (req, res, next) => {
    try {
      if (readView(req, LIST_PARAMS) !== null) {
        res.json({ data: releaseListOperation(opDeps, { limit: intParam(req, 'limit'), offset: intParam(req, 'offset') }) });
        return;
      }
      res.json({ releases: releases.listReleases() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Partial<CreateReleaseRequest>;
      // 2.1.139 (dto `release-create-request`): the optional human consent to
      // absorb the work of the running workflow run with this id. A present
      // non-string value is a malformed body.
      const rawAcknowledgedRunId: unknown = body.acknowledgedRunId;
      if (rawAcknowledgedRunId !== undefined && typeof rawAcknowledgedRunId !== 'string') {
        throw new DomainError('VALIDATION', 'acknowledgedRunId must be a string');
      }
      const acknowledgedRunId = rawAcknowledgedRunId as string | undefined;
      // 2.1.47 (M17 g4rsukyw): the release mutex covers the transaction AND the
      // commit-on-release — a creation waits while a shadow acceptance (or
      // another creation) holds it. 2.1.121 (M17 1gm93tt7): a workflow run
      // `running` in the repository refuses 409 RELEASE_WORKFLOW_RUNNING first,
      // before the mutex — 2.1.139: unless the body acknowledges exactly that run.
      await releases.assertNoWorkflowRunning(acknowledgedRunId);
      const created = await releases.withReleaseMutex(async () => {
        const release = releases.createRelease(
          { name: body.name ?? '', description: body.description ?? '' },
          'user',
        );
        ws?.broadcast({ kind: 'release:created', releaseId: release.id, name: release.name });
        // M28: best-effort git commit AFTER the release is persisted. Non-fatal —
        // gitSync rides this synchronous response and never blocks release
        // creation. 2.1.14 (M17 hybasevj): `null` when the `commitOnRelease` gate
        // did not let it through (no detected repository, detached/unborn HEAD
        // — 2.1.111: no config switch gates it); the UI reacts only to
        // `status: 'error'`. 2.1.131 (M28 33dtpmme): the commit lands on the
        // current HEAD, so `gitSync` carries `status`, `sha`, `branch` (plus
        // `message`/`recovery` on failure) — no `switched`. The metadata file
        // was written by `createRelease` above whatever the repository state.
        const gitSync = gitService ? await gitService.commitOnRelease(release) : null;
        return { ...release, gitSync };
      });
      // 2.1.55 (M17 w6cocvik, M28 sw1u84nn): best-effort push of the branch the
      // release commit landed on — after the commit released the repository
      // lock (and outside the release mutex: a slow remote never holds up the
      // next release). Its own field, separate from the commit's `gitSync`;
      // `null` when the push gate did not let it through. A failed push never
      // fails the release.
      const gitPush = gitService ? await gitService.pushOnRelease(created.gitSync) : null;
      const answer: CreateReleaseResponse = { ...created, gitPush };
      res.status(201).json(answer);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:name', (req, res, next) => {
    try {
      const release = releases.getRelease(releaseNameParam(req.params.name));
      res.json(release);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:name', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as {
        name?: string;
        description?: string;
      };
      // 2.1.125 (dto `release-update-request`, M17 `6uqvirjb`): the edit covers
      // `name` and `description` only. Work is never added to an existing
      // release — it enters the next one — so an `assignUnreleased` field in
      // the body, whatever its value, is refused with 400 VALIDATION. The
      // answer is the plain `ReleaseDetail`: no `gitSync`, no `gitPush`.
      if (typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, 'assignUnreleased')) {
        throw new DomainError(
          'VALIDATION',
          'assignUnreleased is not accepted: work is never added to an existing release, it enters the next one',
        );
      }
      const release = await releases.updateRelease({
        releaseName: releaseNameParam(req.params.name),
        name: body.name,
        description: body.description,
      });
      ws?.broadcast({ kind: 'release:updated', releaseId: release.id, name: release.name });
      res.json(release);
    } catch (err) {
      next(err);
    }
  });

  /**
   * Internal-only consumer: konsumowane wyłącznie przez stronę release detail
   * (UI L5) do renderowania kart `single_element` w stanie `from` dla deleted
   * entities. Projekcja domyślna to surowy SpecSnapshot czytany z gita (drzewo
   * commita-markera wydania, 2.1.125); `view=operation` zwraca payload `release_show` w
   * `{ data }`. Wydanie bez commita-markera ⇒ 409 RELEASE_CONTENT_UNAVAILABLE.
   *
   * 2.1.118 (endpoint `get-api-releases-nameorid-snapshot`): `view=presence`
   * zwraca `{ data }` z payloadem `release_show` w projekcji obecności
   * (`ReleasePresence`). Oba widoki operacji przyjmują te same parametry
   * (`include`, `entityTypes`, `paths`, `slugs`, `limit`, `offset`); projekcję
   * wybiera wyłącznie `view` — `projection` nie jest parametrem trasy.
   */
  router.get('/:name/snapshot', async (req, res, next) => {
    try {
      // ASSUMPTION:dev-0023 — `projection` in the query is refused (400
      // INVALID_ARGUMENT naming `view=presence`), not silently ignored.
      if (req.query.projection !== undefined) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          '`projection` is not a parameter of this route — the projection is chosen by `view`',
          'pass `view=presence` for presence rows, or `view=operation` for the identification payload',
        );
      }
      const view = readView(req, SHOW_PARAMS, SHOW_VIEWS);
      if (view !== null) {
        const params = {
          releaseName: releaseNameParam(req.params.name),
          include: listParam(req, 'include') as IncludeFilter[] | undefined,
          entityTypes: listParam(req, 'entityTypes'),
          paths: listParam(req, 'paths'),
          slugs: listParam(req, 'slugs'),
          limit: intParam(req, 'limit'),
          offset: intParam(req, 'offset'),
        };
        const data =
          view === 'presence'
            ? await releaseShowOperation(opDeps, { ...params, projection: 'presence' })
            : await releaseShowOperation(opDeps, params);
        res.json({ data });
        return;
      }
      const snap = await releases.getReleaseSnapshot(releases.resolveReleaseId(releaseNameParam(req.params.name)));
      res.json(snap);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:from/diff/:to', async (req, res, next) => {
    try {
      // 2.1.11 — `:from` takes `initial` / `null` for the empty state, `:to` takes
      // `current` for the working tree (2.1.125, M17 `0v4jn7hz`: against the tree
      // of `:from`'s marker, committed and uncommitted changes alike —
      // `getUnreleasedDiff`). Both projections share the literal matrix with the
      // operation, so `initial → current` is a 400 here too, `view` or not.
      // The literal is matched BEFORE any name resolution: `current` is reserved,
      // so even a legacy release carrying that name never shadows it.
      const fromSeg = req.params.from;
      const toSeg = req.params.to;
      if (readView(req, DIFF_PARAMS) !== null) {
        const data = await releaseDiffOperation(opDeps, {
          fromReleaseName: releaseNameParam(fromSeg),
          toReleaseName: releaseNameParam(toSeg),
          include: listParam(req, 'include', DIFF_INCLUDE_VALUES) as IncludeFilter[] | undefined,
          entityTypes: listParam(req, 'entityTypes'),
          slugs: listParam(req, 'slugs'),
          roots: listParam(req, 'roots'),
          paths: listParam(req, 'paths'),
          summaryOnly: boolParam(req, 'summaryOnly'),
          limit: intParam(req, 'limit'),
          offset: intParam(req, 'offset'),
          sectionOffset: intParam(req, 'sectionOffset'),
          sectionLimit: intParam(req, 'sectionLimit'),
          // 2.1.193 — passed as given: the operation owns the allowed values
          // and refuses any other with `VALIDATION`, as in every channel.
          entityView: req.query.entityView as ReleaseDiffParams['entityView'],
        });
        res.json({ data });
        return;
      }
      // The raw projection (the UI's coloured diff) exposes no filters.
      const { from, to } = resolveDiffRange(releaseNameParam(fromSeg), releaseNameParam(toSeg));
      const toId = to === CURRENT_RELEASE_NAME ? null : releases.resolveReleaseId(to);
      const fromId = from === null ? null : releases.resolveReleaseId(from);
      res.json(toId === null ? await releases.getUnreleasedDiff(fromId) : await releases.getReleaseDiff(fromId, toId));
    } catch (err) {
      next(err);
    }
  });

  router.post('/:name/restore', async (req, res, next) => {
    try {
      // The name resolves to the technical id here; a literal or an unknown
      // name is a 404 before any restore runs.
      const releaseId = releases.resolveReleaseId(releaseNameParam(req.params.name));
      const body = (req.body ?? {}) as {
        scope?: 'entity' | 'page' | 'spec';
        target?: { type?: string; slug?: string; path?: string };
      };
      const scope = body.scope ?? 'spec';
      if (scope === 'entity') {
        const target = body.target ?? {};
        if (!target.type || !target.slug) {
          return res.status(400).json({
            error: { code: 'VALIDATION', message: 'scope=entity requires target.type + target.slug' },
          });
        }
        const result = releases.restoreEntity({
          type: target.type as Parameters<typeof releases.restoreEntity>[0]['type'],
          slug: target.slug,
          releaseId,
        });
        res.json(result);
        return;
      }
      if (scope === 'page') {
        const target = body.target ?? {};
        if (!target.path) {
          return res.status(400).json({
            error: { code: 'VALIDATION', message: 'scope=page requires target.path' },
          });
        }
        const result = await releases.restorePage({ path: target.path, releaseId });
        res.json(result);
        return;
      }
      // scope === 'spec' (default)
      const result = await releases.restoreSpec({ releaseId });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

/**
 * 2.1.11: a path segment is a release NAME, never an id — `12` is the release
 * named `12`. Express has already percent-decoded the segment (`team%2Fv1` →
 * `team/v1`), so decoding again would corrupt a name carrying `%`.
 */
function releaseNameParam(value: string | undefined): string {
  if (!value) throw new DomainError('VALIDATION', 'missing release name');
  return value;
}

/** The query keys each operation route reads under `view=operation` — its operation's parameters. */
const LIST_PARAMS = ['limit', 'offset'] as const;
const SHOW_PARAMS = ['include', 'entityTypes', 'paths', 'slugs', 'limit', 'offset'] as const;
const DIFF_PARAMS = [
  'include',
  'entityTypes',
  'slugs',
  'roots',
  'paths',
  'summaryOnly',
  'limit',
  'offset',
  'sectionOffset',
  'sectionLimit',
  'entityView',
] as const;
const OPERATION_VIEWS = ['operation'] as const;
/** 2.1.118 — the snapshot route has two views of `release_show`: identification and presence. */
const SHOW_VIEWS = ['operation', 'presence'] as const;

/**
 * The route's `view`, enforced both ways: an unknown value is a 400, and so is
 * an operation parameter given WITHOUT one of the route's views — answering it
 * with the default projection would silently ignore a filter the caller asked
 * for. Returns the view, or `null` for the default projection.
 */
function readView(
  req: Request,
  operationParams: readonly string[],
  views: readonly string[] = OPERATION_VIEWS,
): string | null {
  const view = req.query.view;
  const named = views.map((v) => `\`view=${v}\``).join(' or ');
  if (view !== undefined && (typeof view !== 'string' || !views.includes(view))) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `unknown view '${String(view)}' — this route accepts: ${views.join(', ')}`,
      `omit \`view\` for the default projection, or pass ${named} for the operation payload`,
    );
  }
  if (typeof view === 'string') return view;
  const stray = operationParams.filter((p) => req.query[p] !== undefined);
  if (stray.length > 0) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${stray.join(', ')} ${stray.length === 1 ? 'is a parameter' : 'are parameters'} of ${named} — the default projection takes none`,
      `add ${named} to the query to get the operation payload with these parameters`,
    );
  }
  return null;
}

/**
 * A list parameter: the key repeated (`entityTypes=a&entityTypes=b`). Empty elements are kept and validated by the operation.
 * `includeValues` — the dimensions the route's operation knows (2.1.121: `release_diff` also takes `files`).
 */
function listParam(req: Request, key: string, includeValues: readonly string[] = INCLUDE_VALUES): string[] | undefined {
  const raw = req.query[key];
  if (raw === undefined) return undefined;
  const values = Array.isArray(raw) ? raw : [raw];
  if (!values.every((v): v is string => typeof v === 'string')) {
    throw new DomainError('INVALID_ARGUMENT', `${key} must be a list of strings, given as the repeated key ${key}=a&${key}=b`);
  }
  if (key === 'include') {
    const bad = values.filter((v) => !includeValues.includes(v));
    if (bad.length > 0) {
      throw new DomainError('INVALID_ARGUMENT', `include: unknown value(s) ${bad.join(', ')} — expected ${includeValues.join(', ')}`);
    }
  }
  return values;
}

function intParam(req: Request, key: string): number | undefined {
  const raw = req.query[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^-?\d+$/.test(raw)) {
    throw new DomainError('INVALID_ARGUMENT', `${key} must be an integer`);
  }
  return Number(raw);
}

function boolParam(req: Request, key: string): boolean | undefined {
  const raw = req.query[key];
  if (raw === undefined) return undefined;
  if (raw !== 'true' && raw !== 'false') {
    throw new DomainError('INVALID_ARGUMENT', `${key} must be true or false`);
  }
  return raw === 'true';
}
