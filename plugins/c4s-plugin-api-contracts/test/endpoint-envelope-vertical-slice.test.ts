/**
 * 2.1.118 — the `endpoint` envelope's vertical slice, one contribution per criterion.
 *
 * The former composite `ac-endpoint-koperta-wnosi-pelen-vertical` ("the envelope
 * brings a full vertical slice, the host generates the rest") is split into one
 * criterion per contribution. Each one is asserted on the declaration the
 * envelope hands the host and, where it reaches a consumer, on a REAL host
 * running that declaration in this process (`createPluginTestApp`), so a
 * contribution that is declared but never reaches a consumer does not pass.
 *
 * The frontend contributions (routes, ELEMENTS entry, chip/card/row, edit
 * popover) are rendered in `frontend/endpoint-detail-history-list.render.test.ts`;
 * the `/endpoint` slash command is in the host test `src/client/tiptap/endpoint-envelope-slash.test.ts`; the
 * frontend half of the deactivation is in
 * `src/client/core/plugin-host/endpoint-envelope-deactivation.render.test.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import {
  buildSystemPrompt,
  createPluginTestApp,
  evaluateSlugPattern,
  mainTableOf,
  type PluginTestApp,
} from '@c4s-internal/plugin-test-setup';
import { manifest } from '../src/manifest.js';
import { endpointEntity } from '../src/entity/endpoint/index.js';
import { endpointData, endpointSlugPattern } from '../src/entity/endpoint/schema.js';
import { endpointsRouter } from '../src/entity/endpoint/backend/routes.js';
import type { LinkDtoDeps } from '../src/entity/endpoint/backend/link-dto.js';

type Field = Record<string, unknown> & {
  type: string;
  required?: boolean;
  values?: string[];
  ref?: string;
  unordered?: boolean;
  keyFields?: string[];
  projectionTable?: string;
  item?: { type: string; fields: Record<string, Record<string, unknown>> };
  collection?: { kind: string; identity?: string[] };
};
const schema = endpointData.schema as unknown as Record<string, Field>;

/** Keys a contribution would carry if it hand-wrote what the host generates. */
const HAND_WRITTEN_CRUD = ['crud', 'createSchema', 'updateSchema', 'service'];
const HAND_WRITTEN_PROJECTION = ['table', 'migrations', 'projection', 'project', 'columns'];
const HAND_WRITTEN_SNAPSHOT = ['serializer', 'snapshot', 'restore'];

const SRC = path.join(import.meta.dirname, '../src/entity/endpoint/backend');

/** The `linkedDtos` field, narrowed. */
function linkedDtosField(): Field {
  const field = schema.linkedDtos;
  expect(field).toBeDefined();
  if (!field) throw new Error('data.schema declares no linkedDtos field');
  return field;
}

/** One tool result's JSON body. */
function toolBody(result: unknown): Record<string, unknown> {
  const content = (result as { content?: Array<{ text?: string }> }).content;
  const first = content?.[0];
  expect(first?.text).toBeDefined();
  return JSON.parse(first?.text ?? '{}') as Record<string, unknown>;
}

describe('endpoint envelope — declarations', () => {
  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical] data.schema declares the linked_dtos[] collection of { dto: ref(dto), relation, status_code? } items', () => {
    const linked = linkedDtosField();
    expect(linked.type).toBe('collection');
    expect(linked.collection?.kind).toBe('value');
    expect(linked.item?.type).toBe('object');
    const fields = linked.item?.fields ?? {};
    expect(Object.keys(fields)).toEqual(['dto', 'relation', 'statusCode']);
    // dto: a ref to the `dto` type, required.
    expect(fields.dto).toMatchObject({ type: 'string', required: true, ref: 'dto' });
    // relation: required, one of the three roles.
    expect(fields.relation).toMatchObject({ type: 'enum', values: ['request', 'response', 'error'], required: true });
    // status_code: optional (no `required`), stored in the `status_code` column.
    expect(fields.statusCode).toMatchObject({ type: 'number', column: 'status_code' });
    expect(fields.statusCode?.required).toBeUndefined();
    // The contribution the host registers carries this very declaration.
    expect(endpointEntity.data).toBe(endpointData);
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-2] the envelope brings slugPattern: slugify of the title ("{method} {path}")', () => {
    expect(endpointEntity.slugPattern).toBe(endpointSlugPattern);
    expect(endpointSlugPattern).toEqual([{ op: 'slugify', field: 'title' }]);
    // Evaluated by the host's own evaluator.
    expect(evaluateSlugPattern(endpointSlugPattern, { title: 'GET /api/users/:id' })).toBe('get-api-users-id');
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-12] the envelope brings systemPrompt: roleNoun, the endpoint-tools line and the narrative block', () => {
    const sp = endpointEntity.systemPrompt;
    expect(sp).toBeDefined();
    expect(sp?.roleNoun).toBe('Endpoints');
    expect(sp?.mcpToolsLine).toBe('endpoint-tools: link_dto, unlink_dto');
    expect(sp?.narrativeBlock).toContain('link_dto');
    // No count predicate: the host counts every endpoint.
    expect(sp?.defaultPredicate).toBeUndefined();
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-5] link_dto and unlink_dto write through the generic entity write, with no write path of their own', async () => {
    // Source: the domain verbs carry no SQL, no file write and no persist of their own.
    for (const file of ['link-dto.ts', 'mcp.ts', 'routes.ts']) {
      const src = fs.readFileSync(path.join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      for (const forbidden of [/\.prepare\(/, /\bINSERT\b/i, /DELETE FROM/i, /writeFile/, /\.persist\(/, /\bdb\b\./]) {
        expect(forbidden.test(src), `${file} ${String(forbidden)}`).toBe(false);
      }
    }
    // Behaviour: the router's two verbs reach the ONE write they are given — the whole collection.
    const update = vi.fn(async () => undefined);
    const deps: LinkDtoDeps = {
      reader: {
        getEntity: () => ({}),
        readCollection: () => [],
      },
      update,
    };
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use('/endpoints', endpointsRouter(deps));
    const res = await request(app).post('/endpoints/get-a/dtos').send({ dtoSlug: 'a-dto', relation: 'response', statusCode: 200 });
    expect(res.status).toBe(201);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('get-a', [{ dto: 'a-dto', relation: 'response', statusCode: 200 }]);
  });
});

describe('endpoint envelope — on a real host', () => {
  let t: PluginTestApp;

  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
  });
  afterEach(() => t.cleanup());

  const postEndpoint = (body: Record<string, unknown>) => request(t.app).post(`${t.baseUrl}/endpoints`).send(body);
  const postDto = (body: Record<string, unknown>) => request(t.app).post(`${t.baseUrl}/dtos`).send(body);
  const getEndpoint = (slug: string) => request(t.app).get(`${t.baseUrl}/endpoints/${slug}`);

  /** An endpoint and two DTOs to link it to. */
  async function seed(): Promise<{ endpoint: string; dtos: [string, string] }> {
    const ep = await postEndpoint({ method: 'GET', path: '/api/users' });
    expect(ep.status).toBe(201);
    const a = await postDto({ title: 'UserDto' });
    const b = await postDto({ title: 'ErrorDto' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    return { endpoint: ep.body.data.slug as string, dtos: [a.body.data.slug as string, b.body.data.slug as string] };
  }

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical] linked_dtos[] stores { dto, relation } links with and without a status code', async () => {
    const { endpoint, dtos } = await seed();
    const [user, error] = dtos;
    const patched = await request(t.app)
      .patch(`${t.baseUrl}/endpoints/${endpoint}`)
      .send({ linkedDtos: [{ dto: user, relation: 'response', statusCode: 200 }, { dto: error, relation: 'error' }] });
    expect(patched.status).toBe(200);
    const got = await getEndpoint(endpoint);
    const links = got.body.data.linkedDtos as Array<Record<string, unknown>>;
    expect(links).toHaveLength(2);
    expect(links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dto: user, relation: 'response', statusCode: 200 }),
        expect.objectContaining({ dto: error, relation: 'error' }),
      ]),
    );
    const errorLink = links.find((l) => l.relation === 'error');
    expect(errorLink?.statusCode ?? null).toBeNull();
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-2] the host mints the endpoint slug from slugPattern on create', async () => {
    const res = await postEndpoint({ method: 'POST', path: '/api/orders/{id}/items' });
    expect(res.status).toBe(201);
    expect(res.body.data.title).toBe('POST /api/orders/{id}/items');
    expect(res.body.data.slug).toBe(evaluateSlugPattern(endpointSlugPattern, { title: 'POST /api/orders/{id}/items' }));
    expect(res.body.data.slug).toBe('post-api-orders-id-items');
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-3] the envelope brings the endpoint-tools server with the link_dto tool, and the tool links a DTO', async () => {
    expect(typeof endpointEntity.backend?.mcpServer).toBe('function');
    expect(t.host.buildMcpServers().map((s) => s.name)).toContain('endpoint-tools');
    expect(t.host.listTypeTools('endpoint').map((tool) => tool.name)).toContain('link_dto');

    const { endpoint, dtos } = await seed();
    const result = await t.host.callTypeTool('endpoint', 'link_dto', {
      endpointSlug: endpoint,
      dtoSlug: dtos[0],
      relation: 'response',
      statusCode: 200,
    });
    expect(result).toBeDefined();
    expect(toolBody(result)).toEqual({ linked: true });
    expect((await getEndpoint(endpoint)).body.data.linkedDtos).toEqual([
      expect.objectContaining({ dto: dtos[0], relation: 'response', statusCode: 200 }),
    ]);
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-4] the endpoint-tools server exposes the unlink_dto tool, and the tool removes a link', async () => {
    const names = t.host.listTypeTools('endpoint').map((tool) => tool.name);
    expect(names).toContain('unlink_dto');
    expect(names.sort()).toEqual(['link_dto', 'unlink_dto']);

    const { endpoint, dtos } = await seed();
    await t.host.callTypeTool('endpoint', 'link_dto', { endpointSlug: endpoint, dtoSlug: dtos[0], relation: 'request' });
    expect((await getEndpoint(endpoint)).body.data.linkedDtos).toHaveLength(1);
    const result = await t.host.callTypeTool('endpoint', 'unlink_dto', {
      endpointSlug: endpoint,
      dtoSlug: dtos[0],
      relation: 'request',
    });
    expect(toolBody(result)).toEqual({ unlinked: true });
    expect((await getEndpoint(endpoint)).body.data.linkedDtos).toEqual([]);
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-5] link_dto and unlink_dto go through the host\'s generic update of linkedDtos — version captured, junction projected', async () => {
    const { endpoint, dtos } = await seed();
    const update = vi.spyOn(t.crud, 'update');
    try {
      // Agent door: the MCP tool.
      await t.host.callTypeTool('endpoint', 'link_dto', {
        endpointSlug: endpoint,
        dtoSlug: dtos[0],
        relation: 'response',
        statusCode: 201,
      });
      // User door: the REST route.
      const unlinked = await request(t.app).delete(`${t.baseUrl}/endpoints/${endpoint}/dtos/${dtos[0]}/response`);
      expect(unlinked.status).toBe(200);

      expect(update.mock.calls.map((call: unknown[]) => [call[0], call[1], call[2], call[3]])).toEqual([
        ['endpoint', endpoint, { linkedDtos: [{ dto: dtos[0], relation: 'response', statusCode: 201 }] }, 'agent'],
        ['endpoint', endpoint, { linkedDtos: [] }, 'user'],
      ]);
    } finally {
      update.mockRestore();
    }

    // What the generic write does and the verbs do not: a captured version per write, by actor.
    const versions = await request(t.app).get(`${t.baseUrl}/entities/endpoint/${endpoint}/versions`);
    expect(versions.status).toBe(200);
    const actors = (versions.body.versions as Array<{ changedBy: string }>).map((v) => v.changedBy);
    expect(actors).toContain('agent');
    expect(actors.filter((a) => a === 'user').length).toBeGreaterThanOrEqual(2);
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-12] the systemPrompt contribution reaches the agent prompt, and the count of endpoint takes no predicate', async () => {
    const prompt = buildSystemPrompt({
      host: t.host,
      projectName: 'P',
      cwd: t.cwd,
      roots: [],
      currentPagePath: null,
      currentPageBody: null,
    } as never);
    expect(prompt).toContain(`<entity type="endpoint">${endpointEntity.systemPrompt?.narrativeBlock ?? '<none>'}</entity>`);

    await postEndpoint({ method: 'GET', path: '/a' });
    await postEndpoint({ method: 'GET', path: '/b' });
    const counts = await request(t.app).get(`${t.baseUrl}/entities/counts`);
    expect(counts.status).toBe(200);
    expect(counts.body.counts.endpoint).toBe(2);
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-13] the host generates CRUD for endpoint: create, get, list, update and delete answer with no CRUD code in the envelope', async () => {
    for (const key of HAND_WRITTEN_CRUD) expect(endpointEntity).not.toHaveProperty(key);
    expect(endpointEntity.backend).not.toHaveProperty('service');
    // The envelope's router carries only the two relation verbs — no CRUD route.
    const router = endpointsRouter({ reader: { getEntity: () => null, readCollection: () => [] }, update: async () => {} });
    const routes = (router as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route?.methods ?? {}).join(',').toUpperCase()} ${layer.route?.path ?? ''}`);
    expect(routes.sort()).toEqual(['DELETE /:slug/dtos/:dtoSlug/:relation', 'POST /:slug/dtos']);

    const created = await postEndpoint({ method: 'PUT', path: '/api/things', summary: 'Replace' });
    expect(created.status).toBe(201);
    const slug = created.body.data.slug as string;
    expect((await getEndpoint(slug)).body.data).toMatchObject({ method: 'PUT', path: '/api/things', summary: 'Replace' });
    const list = await request(t.app).get(`${t.baseUrl}/endpoints`);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain(slug);
    const patched = await request(t.app).patch(`${t.baseUrl}/endpoints/${slug}`).send({ summary: 'Replace a thing' });
    expect(patched.status).toBe(200);
    expect(patched.body.data.summary).toBe('Replace a thing');
    const deleted = await request(t.app).delete(`${t.baseUrl}/endpoints/${slug}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.deleted).toBe(true);
    expect((await getEndpoint(slug)).status).toBe(404);
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-14] the host generates the projection of endpoint — its table and the endpoint_dto junction — with no projection code in the envelope', async () => {
    for (const key of HAND_WRITTEN_PROJECTION) expect(endpointEntity).not.toHaveProperty(key);
    const module = t.host.getEntity('endpoint');
    expect(module).not.toBeNull();
    const table = mainTableOf(module as never);
    const columnsOf = (name: string) =>
      (t.db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map((c) => c.name);
    for (const col of ['slug', 'title', 'method', 'path', 'summary', 'description', 'created_at', 'updated_at']) {
      expect(columnsOf(table)).toContain(col);
    }
    // The junction is generated from the linkedDtos declaration.
    expect(linkedDtosField().projectionTable).toBe('endpoint_dto');
    expect(columnsOf('endpoint_dto')).toEqual(expect.arrayContaining(['endpoint_slug', 'dto_slug', 'relation', 'status_code']));

    const { endpoint, dtos } = await seed();
    await t.host.callTypeTool('endpoint', 'link_dto', { endpointSlug: endpoint, dtoSlug: dtos[1], relation: 'error', statusCode: 404 });
    const row = t.db.prepare(`SELECT * FROM ${table} WHERE slug = ?`).get(endpoint) as Record<string, unknown> | undefined;
    expect(row).toMatchObject({ method: 'GET', path: '/api/users', title: 'GET /api/users' });
    const junction = t.db.prepare('SELECT * FROM endpoint_dto WHERE endpoint_slug = ?').all(endpoint);
    expect(junction).toEqual([expect.objectContaining({ dto_slug: dtos[1], relation: 'error', status_code: 404 })]);
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-15] the host generates snapshot and restore for endpoint, with no snapshot code in the envelope', async () => {
    for (const key of HAND_WRITTEN_SNAPSHOT) expect(endpointEntity).not.toHaveProperty(key);

    const { endpoint, dtos } = await seed();
    await t.host.callTypeTool('endpoint', 'link_dto', { endpointSlug: endpoint, dtoSlug: dtos[0], relation: 'response', statusCode: 200 });

    const versions = await request(t.app).get(`${t.baseUrl}/entities/endpoint/${endpoint}/versions`);
    expect(versions.status).toBe(200);
    const numbers = (versions.body.versions as Array<{ version: number }>).map((v) => v.version).sort((a, b) => a - b);
    expect(numbers.length).toBeGreaterThanOrEqual(2);
    const first = numbers[0];
    const last = numbers[numbers.length - 1];
    expect(first).toBeDefined();
    expect(last).toBeDefined();

    // Snapshot: the captured payload carries the declared fields, the junction included.
    const snap = await request(t.app).get(`${t.baseUrl}/entities/endpoint/${endpoint}/versions/${last}`);
    expect(snap.status).toBe(200);
    expect(snap.body.data).toMatchObject({
      method: 'GET',
      path: '/api/users',
      linkedDtos: [expect.objectContaining({ dto: dtos[0], relation: 'response', statusCode: 200 })],
    });

    // Restore: the first version (no links) comes back, junction rows included.
    const restored = await request(t.app).post(`${t.baseUrl}/entities/endpoint/${endpoint}/versions/${first}/restore`);
    expect(restored.status).toBe(200);
    expect((await getEndpoint(endpoint)).body.data.linkedDtos).toEqual([]);
    expect(t.db.prepare('SELECT * FROM endpoint_dto WHERE endpoint_slug = ?').all(endpoint)).toEqual([]);
  });

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-11] the diff slot: the envelope contributes its linkedDtos identity, and the host delta reads it — reordering is no change, a new status code is an item edit', () => {
    // ASSUMPTION:dev-0009 — `diff?` is the optional slot; since 0.2.31 the host
    // refuses a diff FUNCTION, and what the envelope contributes to the delta is
    // the declared element identity of `linkedDtos[]` (and `unordered`).
    expect(endpointEntity).not.toHaveProperty('diff');
    const linked = linkedDtosField();
    expect(linked.collection?.identity).toEqual(['dto', 'relation']);
    expect(linked.unordered).toBe(true);

    const base = {
      slug: 'get-api-users',
      title: 'GET /api/users',
      method: 'GET',
      path: '/api/users',
      summary: '',
      description: null,
      tags: [] as string[],
    };
    const a = {
      ...base,
      linkedDtos: [
        { dto: 'user-dto', relation: 'response', statusCode: 200 },
        { dto: 'error-dto', relation: 'error', statusCode: 404 },
      ],
    };
    const reordered = { ...base, linkedDtos: [...a.linkedDtos].reverse() };
    const recoded = {
      ...base,
      linkedDtos: [
        { dto: 'user-dto', relation: 'response', statusCode: 201 },
        { dto: 'error-dto', relation: 'error', statusCode: 404 },
      ],
    };
    expect(t.host.diff('endpoint', a as never, reordered as never).op).toBe('noop');
    const delta = t.host.diff('endpoint', a as never, recoded as never);
    expect(delta.op).toBe('updated');
    const change = delta.changes[0];
    expect(change).toBeDefined();
    expect(change).toMatchObject({ op: 'item_modified', identity: { dto: 'user-dto', relation: 'response' } });
  });
});

describe('endpoint envelope — deactivated through config.disabledPlugins', () => {
  let t: PluginTestApp;

  beforeEach(async () => {
    t = await createPluginTestApp([manifest], {
      beforeBuild: (cwd) => {
        const file = path.join(cwd, '.claude4spec', 'config.json');
        const config = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        fs.writeFileSync(file, JSON.stringify({ ...config, disabledPlugins: [manifest.name] }, null, 2));
      },
    });
  });
  afterEach(() => t.cleanup());

  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-16] deactivating endpoint withdraws the type contributions of its envelope: schema, CRUD and relation routes, endpoint-tools, system prompt, count', async () => {
    // ASSUMPTION:dev-0008 — the package-axis contribution (the `/endpoint`
    // command) stays by M13 m13plset; everything the TYPE brings goes.
    expect(t.host.getAvailable('endpoint')).not.toBeNull();
    expect(t.host.getEntity('endpoint')).toBeNull();
    expect(t.host.isActive('endpoint')).toBe(false);
    expect(t.host.listEntities().map((m) => m.type)).not.toContain('endpoint');
    // 2.2.26 (M13 `o4ju2d7m`): activation is per plugin — disabling the
    // package switches off the sibling type of the same envelope too.
    expect(t.host.isActive('dto')).toBe(false);

    // Generated CRUD routes and the envelope's relation routes are not mounted.
    expect((await request(t.app).get(`${t.baseUrl}/endpoints`)).status).toBe(404);
    expect((await request(t.app).post(`${t.baseUrl}/endpoints`).send({ method: 'GET', path: '/x' })).status).toBe(404);
    expect((await request(t.app).post(`${t.baseUrl}/endpoints/get-x/dtos`).send({ dtoSlug: 'd', relation: 'request' })).status).toBe(404);

    // The endpoint-tools server and its tools are gone.
    expect(t.host.listTypeTools('endpoint')).toEqual([]);
    expect(t.host.buildMcpServers().map((s) => s.name)).not.toContain('endpoint-tools');

    // No count entry, no system-prompt contribution.
    const counts = await request(t.app).get(`${t.baseUrl}/entities/counts`);
    expect(counts.body.counts).not.toHaveProperty('endpoint');
    const prompt = buildSystemPrompt({
      host: t.host,
      projectName: 'P',
      cwd: t.cwd,
      roots: [],
      currentPagePath: null,
      currentPageBody: null,
    } as never);
    expect(prompt).not.toContain('<entity type="endpoint">');
    expect(prompt).not.toContain(endpointEntity.systemPrompt?.narrativeBlock ?? '<none>');
  });
});
