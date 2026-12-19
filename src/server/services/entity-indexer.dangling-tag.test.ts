/**
 * W13-06 (criterion 13.3-03, M29 `m29edge1`, M18 `0ljsk5jr`) — during indexing a
 * `tags[]` entry whose slug is not in `tags.json` skips THAT assignment, creates
 * no tag, logs a warning, and the entity is still indexed with its other tags.
 *
 * Built on the real pieces — the host with its built-in envelopes, the entity
 * store over a temp dir, the real `TagsService` and `EntityIndexerService` —
 * because the auto-creation this forbids lived in `TagsService.ensure`, which a
 * tags double would never reach.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../../tests/helpers/test-app.js';
import { EntityIndexerService } from './entity-indexer.js';

const stamp = { createdAt: '2020-01-02T03:04:05.678Z', updatedAt: '2021-06-07T08:09:10.111Z' };

describe('indexAll — a tags[] entry outside tags.json (13.3-03)', () => {
  let t: TestApp;
  let indexer: EntityIndexerService;
  let warn: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;

  const writeEntity = (type: string, slug: string, body: Record<string, unknown>, tags: string[]) => {
    const file = path.join(t.entityStore.root, type, `${slug}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const payloadVersion = t.host.getEntity(type)?.payloadVersion ?? 1;
    fs.writeFileSync(file, JSON.stringify({ slug, ...body, tags, payloadVersion, ...stamp }, null, 2) + '\n');
  };
  const tagRows = () => t.db.prepare('SELECT slug, name, color, description FROM tag ORDER BY slug').all();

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

  it('[section:m29edge1] skips the assignment, creates no tag, warns, and still indexes the entity', async () => {
    // The registry: one tag, and the rebuild reads it (from tags.json) first.
    t.tagsService.create({ name: 'Auth' });
    await indexer.indexAll();
    const before = tagRows();
    expect(before).toEqual([expect.objectContaining({ slug: 'auth' })]);

    writeEntity(
      'dto',
      'user-response',
      { title: 'UserResponse', description: null, fields: [], examples: [] },
      ['auth', 'ghost-tag'], // `ghost-tag` is in no tags.json
    );

    await expect(indexer.indexAll()).resolves.toBeUndefined();

    // No tag was created: the registry is exactly what it was.
    expect(tagRows()).toEqual(before);

    // The entity is indexed, with its known tag only.
    expect(t.rawReader.getEntity('dto', 'user-response')).not.toBeNull();
    expect(
      t.db
        .prepare('SELECT entity_type, entity_slug, tag_slug FROM entity_tag ORDER BY tag_slug')
        .all(),
    ).toEqual([{ entity_type: 'dto', entity_slug: 'user-response', tag_slug: 'auth' }]);

    // The skip was logged, naming the entity and the missing tag.
    const warnings = warn.mock.calls.flat().map(String);
    expect(warnings.some((w) => w.includes('dto/user-response') && w.includes('ghost-tag'))).toBe(true);
    expect(warnings.join('\n')).not.toMatch(/restore failed/);
  });
});
