/**
 * 2.1.118 — the `ac` envelope's vertical slice, one contribution per criterion.
 *
 * The former composite `ac-ac-koperta-wnosi-pelen-vertical-slice` ("the envelope
 * brings a full vertical slice, the host generates the rest") is split into one
 * criterion per contribution. Each one is asserted twice where it can be: on the
 * declaration the envelope hands the host, and on a REAL host running that
 * declaration in this process (`createPluginTestApp`), so a contribution that is
 * declared but never reaches a consumer does not pass.
 *
 * The frontend contributions (routes, ELEMENTS entry, chip/card/row, edit
 * popover) are rendered in `frontend/ac-detail-and-list.render.test.ts`; the
 * `/ac` slash command is in the host test `src/client/tiptap/ac-envelope-slash.test.ts`;
 * the frontend half of the deactivation is in
 * `src/client/core/plugin-host/ac-envelope-deactivation.render.test.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  buildSystemPrompt,
  createPluginTestApp,
  evaluateSlugPattern,
  mainTableOf,
  type PluginTestApp,
} from '@c4s-internal/plugin-test-setup';
import { manifest } from '../src/manifest.js';
import { acEntity } from '../src/entity/ac/index.js';
import { acData, acSlugPattern } from '../src/entity/ac/schema.js';
import { AcAnalysisService } from '../src/entity/ac/backend/analysis.service.js';

type Field = Record<string, unknown> & {
  type: string;
  default?: unknown;
  values?: string[];
  item?: { type: string; fields: Record<string, Record<string, unknown>> };
  collection?: { kind: string; identity?: string[] };
};
const schema = acData.schema as unknown as Record<string, Field>;

/** Keys a contribution would carry if it hand-wrote what the host generates. */
const HAND_WRITTEN_CRUD = ['crud', 'createSchema', 'updateSchema'];
const HAND_WRITTEN_PROJECTION = ['table', 'migrations', 'projection', 'project', 'columns'];
const HAND_WRITTEN_SNAPSHOT = ['serializer', 'snapshot', 'restore'];

describe('ac envelope — declarations', () => {
  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice] data.schema declares kind and status, each with a default flag', () => {
    expect(schema.kind).toMatchObject({ type: 'enum', values: ['requirement', 'edge-case'], default: 'requirement' });
    expect(schema.status).toMatchObject({ type: 'enum', values: ['active', 'deprecated'], default: 'active' });
    // The contribution the host registers carries this very declaration.
    expect(acEntity.data).toBe(acData);
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-10] data.schema declares the verifies[] collection whose item is a polymorphic { type, slug } ref', () => {
    const verifies = schema.verifies;
    expect(verifies).toBeDefined();
    if (!verifies) throw new Error('data.schema declares no verifies field');
    expect(verifies.type).toBe('collection');
    expect(verifies.collection).toMatchObject({ kind: 'value', identity: ['type', 'slug'] });
    expect(verifies.item?.type).toBe('object');
    expect(Object.keys(verifies.item?.fields ?? {})).toEqual(['type', 'slug']);
    // Polymorphic: the target type is whatever the sibling `type` says.
    expect(verifies.item?.fields.slug).toMatchObject({ type: 'string', required: true, ref: '$type' });
    expect(verifies.item?.fields.type).toMatchObject({ type: 'string', required: true });
    expect(acEntity.data).toBe(acData);
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-2] the slug follows slugPattern: the ac- prefix, slugify of the title, truncated to 40 characters', () => {
    expect(acEntity.slugPattern).toBe(acSlugPattern);
    expect(acSlugPattern).toEqual([
      { op: 'literal', value: 'ac-' },
      { op: 'slugify', field: 'title' },
      { op: 'truncate', n: 40 },
    ]);
    // Evaluated by the host's own evaluator.
    expect(evaluateSlugPattern(acSlugPattern, { title: 'Login works' })).toBe('ac-login-works');
    const long = evaluateSlugPattern(acSlugPattern, {
      title: 'The endpoint answers with status 204 when the record is deleted successfully',
    });
    expect(long.startsWith('ac-the-endpoint-answers')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(40);
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-7] systemPrompt carries the count predicate: only active criteria are counted (declared as defaultPredicate)', () => {
    // ASSUMPTION:dev-0006 — the host API names the count predicate `defaultPredicate`.
    expect(acEntity.systemPrompt?.defaultPredicate).toEqual({ field: 'status', in: ['active'] });
    expect(acEntity.systemPrompt?.roleNoun).toBe('Acceptance criteria');
  });
});

describe('ac envelope — on a real host', () => {
  let t: PluginTestApp;

  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
  });
  afterEach(() => t.cleanup());

  const post = (body: Record<string, unknown>) => request(t.app).post(`${t.baseUrl}/acs`).send(body);

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice] a criterion created without kind or status gets the declared defaults', async () => {
    const res = await post({ title: 'Defaults apply' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ kind: 'requirement', status: 'active' });
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-10] verifies[] stores { type, slug } refs aimed at any type', async () => {
    const res = await post({
      title: 'Verifies two types',
      verifies: [
        { type: 'endpoint', slug: 'get-api-things' },
        { type: 'dto', slug: 'thing-dto' },
      ],
    });
    expect(res.status).toBe(201);
    const got = await request(t.app).get(`${t.baseUrl}/acs/${res.body.data.slug}`);
    expect(got.body.data.verifies).toEqual(
      expect.arrayContaining([
        { type: 'endpoint', slug: 'get-api-things' },
        { type: 'dto', slug: 'thing-dto' },
      ]),
    );
    expect(got.body.data.verifies).toHaveLength(2);
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-2] the host mints the slug from slugPattern on create', async () => {
    const short = await post({ title: 'Login works' });
    expect(short.body.data.slug).toBe('ac-login-works');
    const long = await post({
      title: 'The endpoint answers with status 204 when the record is deleted successfully',
    });
    expect(long.body.data.slug.startsWith('ac-the-endpoint-answers')).toBe(true);
    expect(long.body.data.slug.length).toBeLessThanOrEqual(40);
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-3] the envelope brings backend.service, the AcAnalysisService domain helper, registered for ac', () => {
    expect(typeof acEntity.backend?.service).toBe('function');
    const service = t.host.getEntityService('ac');
    expect(service).toBeInstanceOf(AcAnalysisService);
    expect(typeof (service as unknown as AcAnalysisService).analyze).toBe('function');
    // A domain helper, not a second write door.
    for (const verb of ['create', 'update', 'delete', 'upsert']) {
      expect((service as unknown as Record<string, unknown>)[verb]).toBeUndefined();
    }
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-4] the envelope brings the ac-tools server with the analyze_ac_against_entities tool', async () => {
    expect(typeof acEntity.backend?.mcpServer).toBe('function');
    expect(t.host.buildMcpServers().map((s) => s.name)).toContain('ac-tools');
    expect(t.host.listTypeTools('ac').map((tool) => tool.name)).toEqual(['analyze_ac_against_entities']);
    const listed = await request(t.app).get(`${t.baseUrl}/entities/ac/tools`);
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).toContain('analyze_ac_against_entities');
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-7] the count predicate reaches the host: the entity count of ac includes active criteria only', async () => {
    const a = await post({ title: 'Active one' });
    const d = await post({ title: 'Deprecated one', status: 'deprecated' });
    expect(a.status).toBe(201);
    expect(d.status).toBe(201);
    const counts = await request(t.app).get(`${t.baseUrl}/entities/counts`);
    expect(counts.status).toBe(200);
    expect(counts.body.counts.ac).toBe(1);
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-8] the host generates CRUD for ac: create, get, list, update and delete answer with no CRUD code in the envelope', async () => {
    // No CRUD in the envelope: no router, no CRUD schemas.
    expect(acEntity.backend?.routes).toBeUndefined();
    for (const key of HAND_WRITTEN_CRUD) expect(acEntity).not.toHaveProperty(key);

    const created = await post({ title: 'CRUD works' });
    expect(created.status).toBe(201);
    const slug = created.body.data.slug as string;
    expect((await request(t.app).get(`${t.baseUrl}/acs/${slug}`)).body.data.title).toBe('CRUD works');
    const list = await request(t.app).get(`${t.baseUrl}/acs`);
    expect(JSON.stringify(list.body)).toContain(slug);
    const patched = await request(t.app).patch(`${t.baseUrl}/acs/${slug}`).send({ kind: 'edge-case' });
    expect(patched.status).toBe(200);
    expect(patched.body.data.kind).toBe('edge-case');
    const deleted = await request(t.app).delete(`${t.baseUrl}/acs/${slug}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.deleted).toBe(true);
    expect((await request(t.app).get(`${t.baseUrl}/acs/${slug}`)).status).toBe(404);
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-15] the host generates the projection of ac from data.schema, with no projection code in the envelope', async () => {
    for (const key of HAND_WRITTEN_PROJECTION) expect(acEntity).not.toHaveProperty(key);
    const module = t.host.getEntity('ac');
    expect(module).not.toBeNull();
    const table = mainTableOf(module as never);
    const columns = (t.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
    for (const col of ['title', 'kind', 'status', 'created_at', 'updated_at']) expect(columns).toContain(col);

    const created = await post({ title: 'Projected row' });
    const slug = created.body.data.slug as string;
    const row = t.db.prepare(`SELECT * FROM ${table} WHERE slug = ?`).get(slug) as Record<string, unknown> | undefined;
    expect(row).toMatchObject({ title: 'Projected row', kind: 'requirement', status: 'active' });
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-16] the host generates snapshot and restore for ac, with no snapshot code in the envelope', async () => {
    for (const key of HAND_WRITTEN_SNAPSHOT) expect(acEntity).not.toHaveProperty(key);

    const created = await post({ title: 'Snapshot me', verifies: [{ type: 'endpoint', slug: 'e-1' }] });
    const slug = created.body.data.slug as string;
    await request(t.app).patch(`${t.baseUrl}/acs/${slug}`).send({ kind: 'edge-case' });

    const versions = await request(t.app).get(`${t.baseUrl}/entities/ac/${slug}/versions`);
    expect(versions.status).toBe(200);
    const numbers = (versions.body.versions as Array<{ version: number }>).map((v) => v.version).sort((a, b) => a - b);
    expect(numbers.length).toBeGreaterThanOrEqual(2);
    const first = numbers[0];

    // Snapshot: the captured payload carries the declared fields.
    const snap = await request(t.app).get(`${t.baseUrl}/entities/ac/${slug}/versions/${first}`);
    expect(snap.status).toBe(200);
    expect(snap.body.data).toMatchObject({
      title: 'Snapshot me',
      kind: 'requirement',
      status: 'active',
      verifies: [{ type: 'endpoint', slug: 'e-1' }],
    });

    // Restore: the first version comes back.
    const restored = await request(t.app).post(`${t.baseUrl}/entities/ac/${slug}/versions/${first}/restore`);
    expect(restored.status).toBe(200);
    expect((await request(t.app).get(`${t.baseUrl}/acs/${slug}`)).body.data.kind).toBe('requirement');
  });

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-6] the diff slot: the envelope contributes its verifies identity, and the host delta reads it — reordering is no change, a new target is', () => {
    // ASSUMPTION:dev-0005 — `diff?` is the optional slot; since 0.2.31 the host
    // refuses a diff FUNCTION, and what the envelope contributes to the delta is
    // the declared element identity of `verifies[]` (and `unordered`).
    expect(acEntity).not.toHaveProperty('diff');
    const verifies = schema.verifies;
    expect(verifies).toBeDefined();
    if (!verifies) throw new Error('data.schema declares no verifies field');
    expect(verifies.collection?.identity).toEqual(['type', 'slug']);
    expect(verifies.unordered).toBe(true);

    const base = { slug: 'ac-x', title: 'X', kind: 'requirement', status: 'active', tags: [] as string[] };
    const a = { ...base, verifies: [{ type: 'endpoint', slug: 'e-1' }, { type: 'dto', slug: 'd-1' }] };
    const reordered = { ...base, verifies: [{ type: 'dto', slug: 'd-1' }, { type: 'endpoint', slug: 'e-1' }] };
    const added = { ...base, verifies: [...a.verifies, { type: 'dto', slug: 'd-2' }] };
    expect(t.host.diff('ac', a as never, reordered as never).op).toBe('noop');
    const delta = t.host.diff('ac', a as never, added as never);
    expect(delta.op).toBe('updated');
    expect(JSON.stringify(delta.changes)).toContain('d-2');
  });
});

describe('ac envelope — deactivated through config.entities', () => {
  let t: PluginTestApp;

  beforeEach(async () => {
    t = await createPluginTestApp([manifest], {
      beforeBuild: (cwd) => {
        const file = path.join(cwd, '.claude4spec', 'config.json');
        const config = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        fs.writeFileSync(file, JSON.stringify({ ...config, entities: ['endpoint', 'dto'] }, null, 2));
      },
    });
  });
  afterEach(() => t.cleanup());

  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-9] deactivating ac withdraws the type contributions of its envelope: schema, CRUD routes, service, ac-tools, system prompt, count', async () => {
    // ASSUMPTION:dev-0004 — the package-axis contributions (`/ac` command,
    // `ac-audit` subagent) stay by M13 m13plset; everything the TYPE brings goes.
    expect(t.host.getAvailable('ac')).not.toBeNull();
    expect(t.host.getEntity('ac')).toBeNull();
    expect(t.host.isActive('ac')).toBe(false);
    expect(t.host.listEntities().map((m) => m.type)).not.toContain('ac');

    // CRUD routes are not mounted.
    expect((await request(t.app).get(`${t.baseUrl}/acs`)).status).toBe(404);
    expect((await request(t.app).post(`${t.baseUrl}/acs`).send({ title: 'No' })).status).toBe(404);

    // The domain service and the ac-tools server are gone.
    expect(t.host.getEntityService('ac')).toBeNull();
    expect(t.host.listTypeTools('ac')).toEqual([]);
    expect(t.host.buildMcpServers().map((s) => s.name)).not.toContain('ac-tools');

    // No count entry, no system-prompt contribution.
    const counts = await request(t.app).get(`${t.baseUrl}/entities/counts`);
    expect(counts.body.counts).not.toHaveProperty('ac');
    const prompt = buildSystemPrompt({
      host: t.host,
      projectName: 'P',
      cwd: t.cwd,
      roots: [],
      currentPagePath: null,
      currentPageBody: null,
    } as never);
    expect(prompt).not.toContain(acEntity.systemPrompt?.narrativeBlock ?? '<none>');
    expect(prompt).not.toContain('analyze_ac_against_entities');
  });
});
