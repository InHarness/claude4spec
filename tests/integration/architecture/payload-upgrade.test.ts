/**
 * The payload upgrade chain, exercised end to end against real entity files.
 *
 * The unit tests in `serialization/payload-upgrade.test.ts` prove the chain
 * composes. They cannot prove the three properties that actually matter, because
 * every one of them is about what the SURROUNDING machinery does or does not do:
 *
 *   1. an upgrade must not stamp `updatedAt` or write an `entity_version` row —
 *      otherwise bumping a type's version rewrites the audit history of every
 *      entity of that type, and the next release diff reports thousands of edits
 *      nobody made;
 *   2. the file must be rewritten ONCE, not on every read;
 *   3. an entity the chain cannot honestly migrate must be skipped without
 *      taking its siblings' rebuild down with it.
 *
 * `endpoint` is the probe throughout because it is the type that actually moved
 * (payload v1 → v2), so its v1 files are the real legacy corpus rather than a
 * synthetic one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { createTestApp, type TestApp } from '../../helpers/test-app.js';
import { EntityIndexerService } from '../../../src/server/services/entity-indexer.js';
import { HostEntityWriter } from '../../../src/server/services/entity-writer.js';
import {
  PROJECTION_IDS,
  ProjectionStatusRegistry,
} from '../../../src/server/services/projection-status.js';
import { ENTITIES_SOURCE } from '../../../src/server/fs/sources.js';

function indexerFor(t: TestApp, projectionStatus?: ProjectionStatusRegistry): EntityIndexerService {
  return new EntityIndexerService(
    t.db,
    t.entityStore,
    t.entitiesWatcher,
    { broadcast: () => {} },
    t.host,
    t.tagsService,
    t.rawReader,
    projectionStatus,
  );
}

/** A watcher event on one entity file — the single-file LOAD path, as opposed to `indexAll()`. */
const loadOne = (indexer: EntityIndexerService, type: string, slug: string): void =>
  indexer.onChange('context:test', ENTITIES_SOURCE, `${type}/${slug}.json`);

const fileOf = (t: TestApp, type: string, slug: string) =>
  path.join(t.entityStore.root, type, `${slug}.json`);

const readFile = (t: TestApp, type: string, slug: string) =>
  JSON.parse(fs.readFileSync(fileOf(t, type, slug), 'utf-8')) as Record<string, unknown>;

const versionRows = (t: TestApp, type: string, slug: string) =>
  (
    t.db
      .prepare(`SELECT COUNT(*) AS c FROM entity_version WHERE entity_type = ? AND entity_slug = ?`)
      .get(type, slug) as { c: number }
  ).c;

/**
 * Write a v1-shaped endpoint file by hand — the shape 0.2.8 actually produced.
 *
 * `name` feeds both the path and the slug, because the slug a real file carries
 * is the one `{method}-{slugify(path)}` produced at create time. A fixture whose
 * slug disagrees with its path is not a legacy file, it is a corrupt one — and
 * it fails in a way that looks like an upgrade bug (the junction's FK rejects a
 * row pointing at an endpoint slug nothing wrote).
 */
function writeV1Endpoint(
  t: TestApp,
  name: string,
  extra: Record<string, unknown> = {},
): { slug: string; createdAt: string; updatedAt: string } {
  const slug = `get-legacy-${name}`;
  const createdAt = '2020-01-02T03:04:05.678Z';
  const updatedAt = '2021-06-07T08:09:10.111Z';
  const v1 = {
    slug,
    method: 'GET',
    path: `/legacy/${name}`,
    // v1 spelled an empty summary as null, against its own `default: ''`.
    summary: null,
    description: null,
    // v1 spelled the junction in COLUMN names.
    linked_dtos: [{ dto_slug: 'user-dto', relation: 'response', status_code: 200 }],
    tags: [],
    createdAt,
    updatedAt,
    ...extra,
  };
  fs.mkdirSync(path.dirname(fileOf(t, 'endpoint', slug)), { recursive: true });
  fs.writeFileSync(fileOf(t, 'endpoint', slug), JSON.stringify(v1, null, 2) + '\n');
  return { slug, createdAt, updatedAt };
}

describe('payload upgrades on the disk-load path', () => {
  let t: TestApp;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    t = await createTestApp();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The DTO the legacy junction points at. A dangling ref would be warned
    // through rather than written, which would hide the junction assertions.
    const dto = await request(t.app).post('/api/dtos').send({ title: 'UserDto', fields: [] });
    expect(dto.status).toBe(201);
  });
  afterEach(() => {
    warn.mockRestore();
    t.cleanup();
  });

  it('[ac:ac-kazdy-typ-deklaruje-payloadversion-pl] [ac:ac-upgrade-payloadu-nie-zmienia-updatedat] rewrites a v1 file to v2 without stamping updatedAt or capturing a version', async () => {
    const stamp = writeV1Endpoint(t, 'one');
    await indexerFor(t).indexAll();

    const file = readFile(t, 'endpoint', 'get-legacy-one');
    expect(file.payloadVersion).toBe(3);
    expect(file.linkedDtos).toEqual([{ dto: 'user-dto', relation: 'response', statusCode: 200 }]);
    expect(file.linked_dtos).toBeUndefined();
    // The declaration's answer, applied to the value it was contradicted about.
    expect(file.summary).toBe('');

    /**
     * The two properties that make an upgrade not-a-mutation. Both would pass
     * accidentally if the assertion were merely "the file changed": the file
     * DOES change, and the question is only what else changed with it.
     */
    expect(file.updatedAt).toBe(stamp.updatedAt);
    expect(file.createdAt).toBe(stamp.createdAt);
    expect(versionRows(t, 'endpoint', 'get-legacy-one')).toBe(0);
  });

  it('[ac:ac-przepisanie-pliku-json-przez-upgrade] rewrites the file exactly once at the first encounter — a second rebuild and the reads leave it byte-identical', async () => {
    writeV1Endpoint(t, 'two');
    const before = fs.readFileSync(fileOf(t, 'endpoint', 'get-legacy-two'), 'utf-8');
    await indexerFor(t).indexAll();

    const afterFirst = fs.readFileSync(fileOf(t, 'endpoint', 'get-legacy-two'), 'utf-8');
    const mtimeFirst = fs.statSync(fileOf(t, 'endpoint', 'get-legacy-two')).mtimeMs;
    // The first encounter, with a chain that succeeds, DID rewrite the file.
    expect(afterFirst).not.toBe(before);
    expect(JSON.parse(afterFirst).payloadVersion).toBe(3);

    // Reads of the entity are not encounters with an older file: never per read.
    expect((await request(t.app).get('/api/endpoints/get-legacy-two')).status).toBe(200);
    expect((await request(t.app).get('/api/endpoints')).status).toBe(200);
    await indexerFor(t).indexAll();

    // Idempotence with no bookkeeping: the marker itself short-circuits the
    // chain, so the rewrite branch is never reached a second time.
    expect(fs.readFileSync(fileOf(t, 'endpoint', 'get-legacy-two'), 'utf-8')).toBe(afterFirst);
    expect(fs.statSync(fileOf(t, 'endpoint', 'get-legacy-two')).mtimeMs).toBe(mtimeFirst);
    expect(versionRows(t, 'endpoint', 'get-legacy-two')).toBe(0);
  });

  it('[ac:ac-upgrade-payloadu-nie-jest-mutacja-dom] an upgrade does not stamp the entity\'s updatedAt — neither in the file nor in the index', async () => {
    const stamp = writeV1Endpoint(t, 'unstamped');
    await indexerFor(t).indexAll();

    // The upgrade did happen — otherwise "updatedAt unchanged" proves nothing.
    expect(readFile(t, 'endpoint', 'get-legacy-unstamped').payloadVersion).toBe(3);
    expect(readFile(t, 'endpoint', 'get-legacy-unstamped').updatedAt).toBe(stamp.updatedAt);
    const row = t.db
      .prepare(`SELECT updated_at FROM endpoint WHERE slug = ?`)
      .get('get-legacy-unstamped') as { updated_at: string };
    expect(row.updated_at).toBe(stamp.updatedAt);
  });

  it('[ac:ac-upgrade-payloadu-nie-tworzy-wpisu-w-l] an upgrade creates no entry in the entity version log', async () => {
    writeV1Endpoint(t, 'unlogged');
    await indexerFor(t).indexAll();

    expect(readFile(t, 'endpoint', 'get-legacy-unlogged').payloadVersion).toBe(3);
    expect(versionRows(t, 'endpoint', 'get-legacy-unlogged')).toBe(0);
  });

  it('[ac:ac-payload-starszej-payloadversion-jest-p] lifts an older payload through the chain on a single load and on a full rebuild, rewriting the .json once when the chain succeeds', async () => {
    // LOAD — one file, through the watcher path.
    writeV1Endpoint(t, 'loaded');
    const indexer = indexerFor(t);
    loadOne(indexer, 'endpoint', 'get-legacy-loaded');
    expect(readFile(t, 'endpoint', 'get-legacy-loaded').payloadVersion).toBe(3);
    expect(readFile(t, 'endpoint', 'get-legacy-loaded').linkedDtos).toEqual([
      { dto: 'user-dto', relation: 'response', statusCode: 200 },
    ]);
    expect(t.rawReader.getEntity('endpoint', 'get-legacy-loaded')).not.toBeNull();
    const loadedOnce = fs.readFileSync(fileOf(t, 'endpoint', 'get-legacy-loaded'), 'utf-8');
    loadOne(indexer, 'endpoint', 'get-legacy-loaded');
    expect(fs.readFileSync(fileOf(t, 'endpoint', 'get-legacy-loaded'), 'utf-8')).toBe(loadedOnce);

    // REBUILD — every file of the type.
    writeV1Endpoint(t, 'rebuilt');
    await indexer.indexAll();
    expect(readFile(t, 'endpoint', 'get-legacy-rebuilt').payloadVersion).toBe(3);
    expect(t.rawReader.getEntity('endpoint', 'get-legacy-rebuilt')).not.toBeNull();
    const rebuiltOnce = fs.readFileSync(fileOf(t, 'endpoint', 'get-legacy-rebuilt'), 'utf-8');
    await indexer.indexAll();
    expect(fs.readFileSync(fileOf(t, 'endpoint', 'get-legacy-rebuilt'), 'utf-8')).toBe(rebuiltOnce);
  });

  it('carries the legacy junction all the way into the projection', async () => {
    writeV1Endpoint(t, 'three');
    await indexerFor(t).indexAll();

    // The end the upgrade exists to reach: the rows, not just the file. A chain
    // that renamed the key but never got it past the writer would still pass
    // every file-level assertion above.
    const links = t.db
      .prepare(`SELECT dto_slug, relation, status_code FROM endpoint_dto WHERE endpoint_slug = ?`)
      .all('get-legacy-three');
    expect(links).toEqual([{ dto_slug: 'user-dto', relation: 'response', status_code: 200 }]);
  });

  it('skips an entity the chain cannot honestly migrate, without failing its siblings', async () => {
    // `method` is declared `required` with no default, so dropping it leaves a
    // gap nothing can derive — a CONTRADICTORY gap, which must refuse rather
    // than invent a verb for someone's API.
    const slug = writeV1Endpoint(t, 'broken').slug;
    const good = writeV1Endpoint(t, 'good');
    const broken = readFile(t, 'endpoint', slug);
    delete broken.method;
    fs.writeFileSync(fileOf(t, 'endpoint', slug), JSON.stringify(broken, null, 2) + '\n');

    const indexer = indexerFor(t);
    await indexer.indexAll();

    expect(t.rawReader.getEntity('endpoint', slug)).toBeNull();
    // The sibling indexed anyway — one unmigratable entity is not a broken boot.
    expect(t.rawReader.getEntity('endpoint', 'get-legacy-good')).not.toBeNull();
    expect(readFile(t, 'endpoint', 'get-legacy-good').updatedAt).toBe(good.updatedAt);
    // 2.1.118 — the refusal is registered (slug and all); the rebuild's log line
    // is a per-type count and names no slug (M29 `ou3zx7q8`, point 7).
    expect(indexer.listUpgradeRefusals().map((e) => e.slug)).toEqual([slug]);
  });

  it('leaves a file the host wrote itself untouched by the chain', async () => {
    // The corpus this release CREATES: written at the current version, so it
    // must short-circuit. If it did not, every entity would be rewritten on
    // every boot forever.
    const created = await request(t.app)
      .post('/api/endpoints')
      .send({ method: 'POST', path: '/api/fresh', summary: 'fresh' });
    expect(created.status).toBe(201);
    const slug = created.body.data.slug as string;

    expect(readFile(t, 'endpoint', slug).payloadVersion).toBe(3);
    const before = fs.readFileSync(fileOf(t, 'endpoint', slug), 'utf-8');
    const versionsBefore = versionRows(t, 'endpoint', slug);

    await indexerFor(t).indexAll();

    expect(fs.readFileSync(fileOf(t, 'endpoint', slug), 'utf-8')).toBe(before);
    expect(versionRows(t, 'endpoint', slug)).toBe(versionsBefore);
  });
});

/**
 * The junction gap — the highest-severity thing this tier could have broken.
 *
 * `EndpointService.upsert` writes the `endpoint` row and nothing else. Until
 * 0.2.9 the per-type `restore` slot called `syncEndpointDtos` immediately after,
 * and that slot is what this tier deletes. If nothing takes over, a boot rebuild
 * writes the row, leaves `endpoint_dto` empty, and the following `persist`
 * writes the emptied `linkedDtos` back into the file — the links are gone from
 * the source of truth, and the rebuild that did it reported success.
 *
 * This has to be an integration test. A unit test with a stub writer cannot see
 * it: the stub is exactly the thing that would have to be wrong.
 */
describe('a projected collection survives the rebuild that reads it', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('keeps every endpoint_dto link across two full rebuilds, and in the file', async () => {
    const post = async (url: string, body: unknown) => {
      const res = await request(t.app).post(url).send(body);
      expect(res.status, `${url}: ${JSON.stringify(res.body)}`).toBeLessThan(400);
      return (res.body as { data: { slug: string } }).data;
    };
    const dtos = [
      (await post('/api/dtos', { title: 'AlphaDto', fields: [] })).slug,
      (await post('/api/dtos', { title: 'BetaDto', fields: [] })).slug,
      (await post('/api/dtos', { title: 'GammaDto', fields: [] })).slug,
    ];
    const endpoint = (await post('/api/endpoints', { method: 'GET', path: '/api/things', summary: 's' })).slug;

    await post(`/api/endpoints/${endpoint}/dtos`, { dtoSlug: dtos[0], relation: 'response', statusCode: 200 });
    await post(`/api/endpoints/${endpoint}/dtos`, { dtoSlug: dtos[1], relation: 'error', statusCode: 404 });
    // A NULL status_code, because it is part of the junction's UNIQUE key and a
    // coercion to 0 would collide with a real one.
    await post(`/api/endpoints/${endpoint}/dtos`, { dtoSlug: dtos[2], relation: 'request', statusCode: null });

    const links = () =>
      (
        t.db
          .prepare(`SELECT COUNT(*) AS c FROM endpoint_dto WHERE endpoint_slug = ?`)
          .get(endpoint) as { c: number }
      ).c;
    expect(links()).toBe(3);

    // Twice: the first rebuild would empty the junction, and the second would
    // then read an already-emptied FILE, so one pass could still look fine.
    await indexerFor(t).indexAll();
    expect(links()).toBe(3);
    await indexerFor(t).indexAll();
    expect(links()).toBe(3);

    const file = readFile(t, 'endpoint', endpoint);
    expect(file.linkedDtos).toHaveLength(3);
    expect((file.linkedDtos as Array<{ dto: string }>).map((l) => l.dto).sort()).toEqual([...dtos].sort());
  });
});

/**
 * What the deleted per-type `restore` hooks were doing BESIDES writing rows.
 *
 * The parity gate compares snapshots, so it could only ever see the payload. It
 * is blind to validation, to warnings, and to error handling — and a review found
 * all three had been dropped along with the hooks they lived in. Each of these
 * exercises the real type through the real write path, because the whole failure
 * mode is "the generic door does not do what the specific one did".
 */
describe('behaviour the per-type restore hooks used to provide', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('warns about a dangling scalar ref, which uiViewRestore used to report by hand', async () => {
    // `designSystemSlug` declares `ref: 'design-system', onMissing: 'warn'`, and
    // there is deliberately no FK — the value is meant to survive its target.
    // `syncProjectionTable` honours `onMissing` for COLLECTION ITEMS only, so
    // removing `uiViewRestore` made a dangling design system completely silent:
    // a rebuild reported clean success and the user found out by opening the view.
    const created = await request(t.app)
      .post('/api/ui-views')
      .send({ title: 'Profile', designSystemSlug: 'never-existed' });
    expect(created.status).toBeLessThan(400);

    const writer = new HostEntityWriter(t.host, t.tagsService, { capture: false }, {
      db: t.db,
      store: t.entityStore,
      versions: null,
    });
    const result = writer.upsert('ui-view', created.body.data.slug, {
      title: 'Profile',
      designSystemSlug: 'never-existed',
    }, 'user');

    expect(result).not.toBeNull();
    expect(result!.warnings?.join() ?? '').toMatch(/never-existed.*does not exist \(dangling\)/);
  });

  it('does not store an endpoint link whose relation is misspelled', async () => {
    // `EndpointService.linkDto` rejected an unknown relation; the generic junction
    // door inserted it verbatim, so it rendered on the detail page and was written
    // back into the entity file as if it were real.
    const dto = await request(t.app).post('/api/dtos').send({ title: 'UserDto', fields: [] });
    const ep = await request(t.app)
      .post('/api/endpoints')
      .send({ method: 'GET', path: '/api/things', summary: 's' });

    const writer = new HostEntityWriter(t.host, t.tagsService, { capture: false }, {
      db: t.db,
      store: t.entityStore,
      versions: null,
    });
    const result = writer.upsert('endpoint', ep.body.data.slug, {
      // `title` is a required column since 0.2.22; the writer takes a whole
      // payload, so this test has to supply what the create derived.
      title: 'GET /api/things',
      method: 'GET',
      path: '/api/things',
      summary: 's',
      linkedDtos: [
        { dto: dto.body.data.slug, relation: 'resposne', statusCode: 200 },
        { dto: dto.body.data.slug, relation: 'response', statusCode: 200 },
      ],
    }, 'user');

    expect(result!.warnings?.join() ?? '').toMatch(/expected one of request, response, error/);
    const links = t.db
      .prepare(`SELECT relation FROM endpoint_dto WHERE endpoint_slug = ?`)
      .all(ep.body.data.slug) as Array<{ relation: string }>;
    // Only the well-formed link survives; the misspelling is not in the table.
    expect(links.map((l) => l.relation)).toEqual(['response']);
  });
});

/**
 * A release restore that cannot upgrade its capture must NOT report success.
 *
 * `upgradeCapture` degraded to the un-upgraded payload, which looked harmless and
 * was the worst option available: `restoreFromSchema` copies only keys matching
 * DECLARED fields, so a v1 capture's `linked_dtos` never reaches the writer,
 * `syncProjectionTables` skips the collection, and the junction keeps TODAY's
 * links — which `persist` then writes into the file as the restored state. The
 * API answered `op: 'updated'` while restoring nothing.
 */
describe('a release restore whose capture cannot be upgraded', () => {
  let t: TestApp;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    t = await createTestApp();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    t.cleanup();
  });

  it('reports a noop with the reason instead of a false success', async () => {
    const { ReleaseService } = await import('../../../src/server/services/release.js');
    const ep = await request(t.app)
      .post('/api/endpoints')
      .send({ method: 'GET', path: '/api/kept', summary: 'kept' });
    expect(ep.status).toBe(201);

    /**
     * Rewrite the real capture into a v1 payload the chain cannot honestly
     * migrate: `method` is `required` with no derivable default, so `classifyGap`
     * refuses rather than inventing an HTTP verb for someone's API.
     *
     * Going through the real capture first, then editing it, keeps the fixture
     * honest about the table's actual shape instead of hand-writing an INSERT
     * against columns this test would have to guess at.
     */
    t.db
      .prepare(
        `UPDATE entity_version SET data = ?, serializer_version = '1'
          WHERE entity_type = 'endpoint' AND entity_slug = ?`,
      )
      .run(JSON.stringify({ slug: ep.body.data.slug, path: '/api/kept' }), ep.body.data.slug);
    t.db
      .prepare(
        `INSERT INTO spec_release (id, name, description, created_by, created_at)
         VALUES (7, 'r7', 'legacy release', 'user', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      )
      .run();
    t.db
      .prepare(`UPDATE entity_version SET release_id = 7 WHERE entity_slug = ?`)
      .run(ep.body.data.slug);

    const releases = new ReleaseService(
      t.db, t.host, t.rawReader, t.versionService, t.tagsService, process.cwd(), t.entityStore,
    ) as unknown as {
      restoreEntity(i: { releaseId: number; type: string; slug: string }): {
        op: string; warnings?: string[];
      };
    };

    const result = releases.restoreEntity({ releaseId: 7, type: 'endpoint', slug: ep.body.data.slug });
    expect(result.op).toBe('noop');
    expect(result.warnings?.join() ?? '').toMatch(/not restored/);
    // And the live entity is untouched, rather than half-written.
    expect(t.rawReader.getEntity('endpoint', ep.body.data.slug)?.data.summary).toBe('kept');
  });
});

/**
 * 2.1.118 (M29 `ou3zx7q8`, M47 `fuox677w`) — a refused upgrade step.
 *
 * `ac` is the probe because its v2 → v3 step is the one real refusing step in
 * the repo: a `text` past the 500-character bound of `title` is refused rather
 * than truncated. A refusal is a result, not a crash: the file stays as it is,
 * the entity stays out of the index, the store registers it once per file, and
 * the log counts it once.
 */
describe('a refused payload upgrade step', () => {
  let t: TestApp;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    t = await createTestApp();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    t.cleanup();
  });

  const stamp = { createdAt: '2020-01-02T03:04:05.678Z', updatedAt: '2021-06-07T08:09:10.111Z' };

  /** A v2-shaped `ac` file, as 0.2.50 wrote it: a label `title` beside the criterion `text`. */
  function writeV2Ac(slug: string, text: string): string {
    const v2 = {
      slug,
      title: text.slice(0, 200),
      text,
      description: null,
      kind: 'requirement',
      status: 'active',
      verifies: [],
      tags: [],
      payloadVersion: 2,
      ...stamp,
    };
    const file = fileOf(t, 'ac', slug);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(v2, null, 2) + '\n');
    return fs.readFileSync(file, 'utf-8');
  }

  const TOO_LONG = 'x'.repeat(600);

  /** Every console.warn line that reports a refused upgrade, single-load or rebuild summary. */
  const refusalLines = (): string[] =>
    warn.mock.calls
      .map((call: unknown[]) => call.map(String).join(' '))
      .filter((line: string) => /payload upgrade/.test(line) && /refused/.test(line));

  it('[ac:ac-plik-encji-ktorego-krok-upgrade-u-odm] leaves the entity file of a refused step on disk unchanged, byte for byte', async () => {
    const before = writeV2Ac('ac-refused-kept', TOO_LONG);
    const mtime = fs.statSync(fileOf(t, 'ac', 'ac-refused-kept')).mtimeMs;
    const indexer = indexerFor(t);

    await indexer.indexAll();
    loadOne(indexer, 'ac', 'ac-refused-kept');

    expect(fs.readFileSync(fileOf(t, 'ac', 'ac-refused-kept'), 'utf-8')).toBe(before);
    expect(fs.statSync(fileOf(t, 'ac', 'ac-refused-kept')).mtimeMs).toBe(mtime);
    expect(t.rawReader.getEntity('ac', 'ac-refused-kept')).toBeNull();
    expect(indexer.listUpgradeRefusals()).toEqual([
      expect.objectContaining({
        type: 'ac',
        slug: 'ac-refused-kept',
        path: 'ac/ac-refused-kept.json',
        from: 2,
        to: 3,
        step: { from: 2, to: 3 },
      }),
    ]);
  });

  it('[ac:ac-zadeklarowanie-albo-zwezenie-maxlengt] narrowing maxLength does not silently truncate the longer values — the step refuses and the full value stays in the file', async () => {
    writeV2Ac('ac-narrowed', TOO_LONG);
    const indexer = indexerFor(t);
    await indexer.indexAll();

    // Not truncated in the file…
    expect(readFile(t, 'ac', 'ac-narrowed').text).toBe(TOO_LONG);
    // …and no truncated copy in the index either.
    expect(t.rawReader.getEntity('ac', 'ac-narrowed')).toBeNull();
    const [entry] = indexer.listUpgradeRefusals();
    expect(entry?.reason).toMatch(/600 characters/);
    expect(entry?.reason).toMatch(/refuses rather than truncating/);
  });

  it('[ac:ac-zwezenie-maxlength-na-polu-z-dluzszym] a field holding values past a narrowed maxLength gives no validation error on a write of an unrelated field', async () => {
    // A current-shape `ac` whose `title` is longer than the declared 500 — the
    // state a narrowing done by the schema alone would leave behind.
    const long = 'y'.repeat(520);
    fs.mkdirSync(path.dirname(fileOf(t, 'ac', 'ac-long-title')), { recursive: true });
    fs.writeFileSync(
      fileOf(t, 'ac', 'ac-long-title'),
      JSON.stringify(
        { slug: 'ac-long-title', title: long, kind: 'requirement', status: 'active', verifies: [], tags: [], payloadVersion: 3, ...stamp },
        null,
        2,
      ) + '\n',
    );
    await indexerFor(t).indexAll();
    expect(t.rawReader.getEntity('ac', 'ac-long-title')).not.toBeNull();

    const res = await request(t.app).patch('/api/acs/ac-long-title').send({ status: 'deprecated' });
    expect(res.status).toBe(200);
    expect(res.body.error).toBeUndefined();
    // The unrelated write landed, and the long value is still whole.
    expect(readFile(t, 'ac', 'ac-long-title').status).toBe('deprecated');
    expect(readFile(t, 'ac', 'ac-long-title').title).toBe(long);
  });

  it('[ac:ac-odmowa-kroku-upgrade-u-nie-powoduje-i] a refused step does not make a read of the entity type end in INDEX_STALE', async () => {
    writeV2Ac('ac-refused-fresh', TOO_LONG);
    writeV2Ac('ac-sibling-fine', 'the sibling is short enough');
    const status = new ProjectionStatusRegistry();
    const indexer = indexerFor(t, status);

    await indexer.indexAll();
    // The single-load path too: a refusal is not a failed reaction, nothing throws.
    expect(() => loadOne(indexer, 'ac', 'ac-refused-fresh')).not.toThrow();

    expect(status.isStale(PROJECTION_IDS.entities, 'ac')).toBe(false);
    expect(status.isGloballyStale(PROJECTION_IDS.entities)).toBe(false);
    expect(() => status.assertFresh(PROJECTION_IDS.entities, 'ac')).not.toThrow();
    // And the type reads: the sibling is there, the refused one is not.
    const list = await request(t.app).get('/api/acs');
    expect(list.status).toBe(200);
    const slugs = (list.body.data as Array<{ slug: string }>).map((e) => e.slug);
    expect(slugs).toContain('ac-sibling-fine');
    expect(slugs).not.toContain('ac-refused-fresh');
  });

  it('[ac:ac-encja-z-odmowa-pojawia-sie-w-indeksie] an entity with a refusal appears in the index once its file is saved in content the chain accepts', async () => {
    writeV2Ac('ac-repaired', TOO_LONG);
    const indexer = indexerFor(t);
    await indexer.indexAll();
    expect(t.rawReader.getEntity('ac', 'ac-repaired')).toBeNull();

    // The author splits the criterion: the same file, now within the bound.
    writeV2Ac('ac-repaired', 'the shortened criterion holds');
    loadOne(indexer, 'ac', 'ac-repaired');

    const entity = t.rawReader.getEntity('ac', 'ac-repaired');
    expect(entity).not.toBeNull();
    expect(entity?.data.title).toBe('the shortened criterion holds');
    expect(indexer.listUpgradeRefusals()).toEqual([]);
    // Accepted, so rewritten once into the current shape.
    expect(readFile(t, 'ac', 'ac-repaired').payloadVersion).toBe(3);
  });

  it('[ac:ac-zapis-encji-pod-slugiem-pliku-z-odmow] a write of an entity under the slug of a refused file is not refused as a taken slug', async () => {
    writeV2Ac('ac-taken-or-not', TOO_LONG);
    const indexer = indexerFor(t);
    await indexer.indexAll();
    expect(indexer.listUpgradeRefusals().map((e) => e.slug)).toEqual(['ac-taken-or-not']);

    const res = await request(t.app)
      .post('/api/acs')
      .send({ slug: 'ac-taken-or-not', title: 'the repaired criterion' });
    expect(res.status).toBe(201);
    expect(res.body.data.slug).toBe('ac-taken-or-not');

    // The write replaced the file with the current shape…
    const file = readFile(t, 'ac', 'ac-taken-or-not');
    expect(file.payloadVersion).toBe(3);
    expect(file.title).toBe('the repaired criterion');
    expect(file).not.toHaveProperty('text');
    // …so the register entry expires right away — no rebuild, no watch event in
    // between: the content changed, the refusal no longer describes the file.
    expect(indexer.listUpgradeRefusals()).toEqual([]);
    expect(t.rawReader.getEntity('ac', 'ac-taken-or-not')).not.toBeNull();
    // A later rebuild keeps it that way.
    await indexer.indexAll();
    expect(indexer.listUpgradeRefusals()).toEqual([]);
    expect(t.rawReader.getEntity('ac', 'ac-taken-or-not')).not.toBeNull();
  });

  it('[ac:ac-pelny-rebuild-z-nowymi-odmowami-loguj] a full rebuild with new refusals logs them in one summary line per entity type', async () => {
    writeV2Ac('ac-refused-one', TOO_LONG);
    writeV2Ac('ac-refused-two', `${TOO_LONG}z`);
    // An endpoint the chain refuses too: `method` is required with no default.
    fs.mkdirSync(path.dirname(fileOf(t, 'endpoint', 'get-no-method')), { recursive: true });
    fs.writeFileSync(
      fileOf(t, 'endpoint', 'get-no-method'),
      JSON.stringify({ slug: 'get-no-method', path: '/no-method', summary: null, description: null, linked_dtos: [], tags: [], ...stamp }, null, 2) + '\n',
    );

    const indexer = indexerFor(t);
    await indexer.indexAll();

    expect(indexer.listUpgradeRefusals()).toHaveLength(3);
    const lines = refusalLines();
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => / 2 ac file/.test(l))).toBeDefined();
    expect(lines.find((l) => / 1 endpoint file/.test(l))).toBeDefined();
    // Slugs go to the consistency report, not to the log.
    for (const line of lines) {
      expect(line).not.toMatch(/ac-refused-one|ac-refused-two|get-no-method/);
    }
  });

  it('[ac:ac-pelny-rebuild-bez-nowych-odmow-nie-lo] a full rebuild without new refusals logs no refusal', async () => {
    writeV2Ac('ac-refused-once', TOO_LONG);
    const indexer = indexerFor(t);
    await indexer.indexAll();
    expect(refusalLines()).toHaveLength(1);

    warn.mockClear();
    // Same file, same chain: the register's key matches, the chain does not run
    // again and there is nothing new to report.
    await indexer.indexAll();

    expect(refusalLines()).toEqual([]);
    expect(t.rawReader.getEntity('ac', 'ac-refused-once')).toBeNull();
    expect(indexer.listUpgradeRefusals().map((e) => e.slug)).toEqual(['ac-refused-once']);
  });
});
