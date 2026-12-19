/**
 * W13-05 (criterion 13.3-02, M29 `m29edge1`) — a `linkedDtos[]` entry pointing at
 * a DTO slug with no file skips THAT junction row, logs a warning, and the
 * rebuild succeeds: no foreign-key failure aborts it, and the endpoint itself and
 * its valid links are indexed.
 *
 * Built on the real pieces — the host with the built-in `api-contracts` envelope,
 * the entity store over a temp dir and a real `EntityIndexerService` — because
 * the FK that would abort the rebuild is the generated projection's, and a host
 * double has none.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../../tests/helpers/test-app.js';
import { EntityIndexerService } from './entity-indexer.js';

const stamp = { createdAt: '2020-01-02T03:04:05.678Z', updatedAt: '2021-06-07T08:09:10.111Z' };

describe('indexAll — a dangling ref-collection entry (13.3-02)', () => {
  let t: TestApp;
  let indexer: EntityIndexerService;
  let warn: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;

  const writeEntity = (type: string, slug: string, body: Record<string, unknown>) => {
    const file = path.join(t.entityStore.root, type, `${slug}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const payloadVersion = t.host.getEntity(type)?.payloadVersion ?? 1;
    fs.writeFileSync(file, JSON.stringify({ slug, ...body, tags: [], payloadVersion, ...stamp }, null, 2) + '\n');
  };

  beforeEach(async () => {
    t = await createTestApp();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    indexer = new EntityIndexerService(
      t.db,
      t.entityStore,
      { suppress: () => {} },
      { broadcast: () => {} },
      t.host,
      t.tagsService,
      t.rawReader,
    );
  });

  afterEach(() => {
    warn.mockRestore();
    log.mockRestore();
    t.cleanup();
  });

  it('[section:m29edge1] skips the junction row of a linkedDtos[] entry whose DTO has no file, warns, and the rebuild succeeds', async () => {
    writeEntity('dto', 'user-response', { title: 'UserResponse', description: null, fields: [], examples: [] });
    writeEntity('endpoint', 'get-api-users', {
      title: 'GET /api/users',
      method: 'GET',
      path: '/api/users',
      summary: '',
      description: null,
      linkedDtos: [
        { dto: 'user-response', relation: 'response', statusCode: 200 },
        // No `dto/ghost-dto.json` on disk: a dangling ref.
        { dto: 'ghost-dto', relation: 'error', statusCode: 404 },
      ],
    });
    // A sibling indexed after the endpoint must not be lost to a rolled-back rebuild.
    writeEntity('endpoint', 'post-api-users', {
      title: 'POST /api/users',
      method: 'POST',
      path: '/api/users',
      summary: '',
      description: null,
      linkedDtos: [{ dto: 'user-response', relation: 'request' }],
    });

    await expect(indexer.indexAll()).resolves.toBeUndefined();

    // The rebuild committed: both endpoints and the DTO are in the index.
    const slugs = (t.db.prepare('SELECT slug FROM endpoint ORDER BY slug').all() as Array<{ slug: string }>).map(
      (r) => r.slug,
    );
    expect(slugs).toEqual(['get-api-users', 'post-api-users']);
    expect(t.rawReader.getEntity('dto', 'user-response')).not.toBeNull();

    // Only the dangling junction row was skipped; the valid ones landed.
    const junction = t.db
      .prepare('SELECT endpoint_slug, dto_slug, relation FROM endpoint_dto ORDER BY endpoint_slug, dto_slug')
      .all();
    expect(junction).toEqual([
      { endpoint_slug: 'get-api-users', dto_slug: 'user-response', relation: 'response' },
      { endpoint_slug: 'post-api-users', dto_slug: 'user-response', relation: 'request' },
    ]);

    // The skip was logged, naming the entity and the missing DTO.
    const warnings = warn.mock.calls.flat().map(String);
    expect(warnings.some((w) => w.includes('endpoint/get-api-users') && w.includes('ghost-dto'))).toBe(true);
    // And nothing was reported as a failed restore or a foreign-key abort.
    expect(warnings.join('\n')).not.toMatch(/restore failed|FOREIGN KEY/);
  });
});
