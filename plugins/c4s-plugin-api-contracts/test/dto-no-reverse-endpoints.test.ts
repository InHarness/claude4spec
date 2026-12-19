/**
 * Criterion 13.3-09 — a dto file carries no reverse list of endpoints.
 *
 * The endpoint↔DTO edge is kept once: on the endpoint side (`linkedDtos[]` in the
 * endpoint file) and in its projection, the `endpoint_dto` junction (M29
 * `hfgqgms3`). The dto file is a snapshot generated from the dto's logical schema
 * (M29 `m29lay001`, `m29det001`), so it can carry only what that schema declares —
 * and the schema declares no field pointing back at endpoints. Linking or
 * unlinking a DTO is a write of the ENDPOINT, so it must not touch the dto file's
 * bytes either.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createPluginTestApp, type PluginTestApp } from '@c4s-internal/plugin-test-setup';
import { manifest } from '../src/manifest.js';
import { dtoEntity } from '../src/entity/dto/index.js';
import { dtoData } from '../src/entity/dto/schema.js';

/** Any key that would spell a reverse endpoint list in a dto payload. */
const REVERSE_KEY = /endpoint/i;

/** Every key of a JSON value, at any depth. */
function keysDeep(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out.push(key);
      keysDeep(inner, out);
    }
  }
  return out;
}

describe('dto — no reverse list of endpoints (13.3-09)', () => {
  it('the dto schema declares no field referring to endpoints', () => {
    expect(dtoEntity.data).toBe(dtoData);
    const schema = dtoData.schema as Record<string, Record<string, unknown>>;
    for (const [name, field] of Object.entries(schema)) {
      expect(REVERSE_KEY.test(name), name).toBe(false);
      expect(field.ref, name).not.toBe('endpoint');
    }
    expect(JSON.stringify(schema)).not.toMatch(/"ref":"endpoint"/);
  });

  describe('on a real host', () => {
    let t: PluginTestApp;

    beforeEach(async () => {
      t = await createPluginTestApp([manifest]);
    });
    afterEach(() => t.cleanup());

    const dtoFile = (slug: string) => path.join(t.cwd, '.claude4spec', 'entities', 'dto', `${slug}.json`);
    const endpointFile = (slug: string) => path.join(t.cwd, '.claude4spec', 'entities', 'endpoint', `${slug}.json`);

    async function seedLinked(): Promise<{ endpoint: string; dto: string }> {
      const dto = await request(t.app).post(`${t.baseUrl}/dtos`).send({ title: 'UserDto' });
      expect(dto.status).toBe(201);
      const ep = await request(t.app).post(`${t.baseUrl}/endpoints`).send({ method: 'GET', path: '/api/users' });
      expect(ep.status).toBe(201);
      return { endpoint: ep.body.data.slug as string, dto: dto.body.data.slug as string };
    }

    it('linking a DTO writes the edge to the endpoint file and the junction, never to the dto file', async () => {
      const { endpoint, dto } = await seedLinked();
      expect(fs.existsSync(dtoFile(dto))).toBe(true);
      const before = fs.readFileSync(dtoFile(dto), 'utf8');

      await t.host.callTypeTool('endpoint', 'link_dto', {
        endpointSlug: endpoint,
        dtoSlug: dto,
        relation: 'response',
        statusCode: 200,
      });

      // The edge lives on the endpoint side …
      const endpointPayload = JSON.parse(fs.readFileSync(endpointFile(endpoint), 'utf8')) as Record<string, unknown>;
      expect(JSON.stringify(endpointPayload)).toContain(dto);
      // … and in the junction.
      expect(t.db.prepare('SELECT * FROM endpoint_dto WHERE dto_slug = ?').all(dto)).toEqual([
        expect.objectContaining({ endpoint_slug: endpoint, relation: 'response', status_code: 200 }),
      ]);

      // The dto file is byte-identical and names no endpoint.
      const after = fs.readFileSync(dtoFile(dto), 'utf8');
      expect(after).toBe(before);
      const payload = JSON.parse(after) as unknown;
      expect(keysDeep(payload).filter((k) => REVERSE_KEY.test(k))).toEqual([]);
      expect(after).not.toContain(endpoint);
    });

    it('a dto written after the link still carries no reverse list — file and captured version alike', async () => {
      const { endpoint, dto } = await seedLinked();
      await t.host.callTypeTool('endpoint', 'link_dto', { endpointSlug: endpoint, dtoSlug: dto, relation: 'request' });

      // A write of the dto itself re-emits its snapshot from the schema.
      const patched = await request(t.app).patch(`${t.baseUrl}/dtos/${dto}`).send({ description: 'A user' });
      expect(patched.status).toBe(200);

      const file = fs.readFileSync(dtoFile(dto), 'utf8');
      expect(keysDeep(JSON.parse(file)).filter((k) => REVERSE_KEY.test(k))).toEqual([]);
      expect(file).not.toContain(endpoint);

      const versions = await request(t.app).get(`${t.baseUrl}/entities/dto/${dto}/versions`);
      expect(versions.status).toBe(200);
      const numbers = (versions.body.versions as Array<{ version: number }>).map((v) => v.version);
      expect(numbers.length).toBeGreaterThanOrEqual(1);
      for (const version of numbers) {
        const snap = await request(t.app).get(`${t.baseUrl}/entities/dto/${dto}/versions/${version}`);
        expect(snap.status).toBe(200);
        expect(keysDeep(snap.body.data).filter((k) => REVERSE_KEY.test(k))).toEqual([]);
        expect(JSON.stringify(snap.body.data)).not.toContain(endpoint);
      }
    });
  });
});
