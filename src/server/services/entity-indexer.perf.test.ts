/**
 * W13-10 (criterion 13.3-07, M29 `kqrmcy8f`) — a full rebuild of about 320
 * entity files runs in ONE transaction and finishes under 1 s.
 *
 * Built on the real pieces — the host with its built-in envelopes, the entity
 * store over a temp dir, the real `TagsService` and `EntityIndexerService` — so
 * the measured path is the one a project build takes: read and parse in slices,
 * then clear and refill the projection (junction rows and tag assignments
 * included) in a single synchronous transaction.
 *
 * The fixture is generated: 160 DTOs and 160 endpoints, every endpoint linking
 * two DTOs, every entity carrying tag assignments from an eight-tag `tags.json`.
 *
 * The bound is the criterion's own 1 s everywhere: the suite has no CI margin
 * convention, so none is applied here.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../../tests/helpers/test-app.js';
import { EntityIndexerService } from './entity-indexer.js';

const BUDGET_MS = 1_000;

const DTOS = 160;
const ENDPOINTS = 160;
const TAG_NAMES = ['Auth', 'Users', 'Billing', 'Orders', 'Search', 'Admin', 'Reports', 'Files'];

const stamp = { createdAt: '2020-01-02T03:04:05.678Z', updatedAt: '2021-06-07T08:09:10.111Z' };
const pad = (n: number) => String(n).padStart(3, '0');

describe('indexAll — performance of a full rebuild (13.3-07)', () => {
  let t: TestApp;
  let indexer: EntityIndexerService;
  let warn: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;
  let tagSlugs: string[];

  const writeEntity = (type: string, slug: string, body: Record<string, unknown>, tags: string[]) => {
    const file = path.join(t.entityStore.root, type, `${slug}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const payloadVersion = t.host.getEntity(type)?.payloadVersion ?? 1;
    fs.writeFileSync(file, JSON.stringify({ slug, ...body, tags, payloadVersion, ...stamp }, null, 2) + '\n');
  };
  const count = (sql: string) => (t.db.prepare(sql).get() as { c: number }).c;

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
    tagSlugs = TAG_NAMES.map((name) => t.tagsService.create({ name }).slug);

    for (let i = 0; i < DTOS; i += 1) {
      writeEntity(
        'dto',
        `dto-${pad(i)}`,
        {
          title: `Dto${pad(i)}`,
          description: `Generated DTO number ${i}.`,
          fields: [],
          examples: [],
        },
        [tagSlugs[i % tagSlugs.length]!, tagSlugs[(i + 3) % tagSlugs.length]!],
      );
    }
    for (let i = 0; i < ENDPOINTS; i += 1) {
      writeEntity(
        'endpoint',
        `endpoint-${pad(i)}`,
        {
          title: `GET /api/resource-${i}`,
          method: i % 2 === 0 ? 'GET' : 'POST',
          path: `/api/resource-${i}`,
          summary: `Generated endpoint ${i}`,
          description: null,
          linkedDtos: [
            { dto: `dto-${pad(i % DTOS)}`, relation: 'response', statusCode: 200 },
            { dto: `dto-${pad((i + 1) % DTOS)}`, relation: 'request' },
          ],
        },
        [tagSlugs[i % tagSlugs.length]!],
      );
    }
  });

  afterEach(() => {
    warn.mockRestore();
    log.mockRestore();
    t.cleanup();
  });

  it('[section:kqrmcy8f] rebuilds ~320 entity files in one transaction in under 1 s', async () => {
    // Count the transactions that COMMIT on their own: a `db.transaction()` run
    // while another is open is a savepoint inside it, not a commit.
    const db = t.db;
    const original = db.transaction.bind(db);
    let topLevel = 0;
    const transaction = vi.spyOn(db, 'transaction').mockImplementation(((fn: (...args: unknown[]) => unknown) => {
      const tx = original(fn);
      return (...args: unknown[]) => {
        if (!db.inTransaction) topLevel += 1;
        return tx(...args);
      };
    }) as unknown as typeof db.transaction);

    const startedAt = performance.now();
    await indexer.indexAll();
    const elapsed = performance.now() - startedAt;

    // Everything landed: the entities, their junction rows and tag assignments.
    expect(count('SELECT COUNT(*) AS c FROM dto')).toBe(DTOS);
    expect(count('SELECT COUNT(*) AS c FROM endpoint')).toBe(ENDPOINTS);
    expect(count('SELECT COUNT(*) AS c FROM endpoint_dto')).toBe(ENDPOINTS * 2);
    expect(count('SELECT COUNT(*) AS c FROM entity_tag')).toBe(DTOS * 2 + ENDPOINTS);
    expect(warn.mock.calls.flat().map(String).join('\n')).not.toMatch(/restore failed|skip /);

    // ONE transaction: every other `db.transaction()` the rebuild opened (the
    // per-entity service upserts, the tags projection) ran nested inside it.
    transaction.mockRestore();
    expect(topLevel).toBe(1);

    expect(elapsed, `full rebuild of ${DTOS + ENDPOINTS} files took ${Math.round(elapsed)}ms`).toBeLessThan(
      BUDGET_MS,
    );
  });
});
