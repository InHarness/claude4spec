/**
 * 2.1.118 (M19 `jvbx0hru`) — `check_consistency` rule 17: an entity file on disk
 * whose payload upgrade step refused is reported as a `rejectedPayloads` row.
 *
 * The rule has no scan of its own and never runs the chain: it reads the entity
 * store's register of refusals (M29 `ou3zx7q8`), which the REAL entity indexer
 * fills while it loads the files. So every test here builds the real pieces —
 * the host with the built-in envelopes (`ac` with its real `acV2ToV3`), the
 * entity store over a temp dir, a real `EntityIndexerService` — and asks the
 * `reference-tools` server over MCP, the rendering the criteria verify.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createTestApp, type TestApp } from '../../../tests/helpers/test-app.js';
import { EntityIndexerService } from '../services/entity-indexer.js';
import { createDiscoveryCore } from '../discovery/index.js';
import { SerializationEngine } from '../core/plugin-host/serialization-engine.js';
import { CONSISTENCY_RULE_IDS } from '../discovery/ops/consistency.js';
import { createReferenceToolsServer } from './reference-tools.js';

interface RejectedPayloadRow {
  type: string;
  slug: string;
  path: string;
  fromVersion: number;
  toVersion: number;
  reason: string;
}

interface ToolResult {
  isError: boolean;
  body: Record<string, unknown>;
}

const stamp = { createdAt: '2020-01-02T03:04:05.678Z', updatedAt: '2021-06-07T08:09:10.111Z' };
const TOO_LONG = 'x'.repeat(600);

describe('check_consistency — rule 17, entities refused by a payload upgrade (2.1.118)', () => {
  let t: TestApp;
  let indexer: EntityIndexerService;
  let client: Client;
  let warn: ReturnType<typeof vi.spyOn>;

  const fileOf = (type: string, slug: string) => path.join(t.entityStore.root, type, `${slug}.json`);

  /** A v2-shaped `ac` file, as 0.2.50 wrote it: a label `title` beside the unbounded criterion `text`. */
  function writeV2Ac(slug: string, text: string): void {
    const file = fileOf('ac', slug);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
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
        },
        null,
        2,
      ) + '\n',
    );
  }

  async function call(args: Record<string, unknown> = {}): Promise<ToolResult> {
    const res = await client.callTool({ name: 'check_consistency', arguments: args });
    const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
    return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
  }

  async function report(args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const { isError, body } = await call(args);
    expect(isError).toBe(false);
    return body;
  }

  const rowsOf = (body: Record<string, unknown>) => body.rejectedPayloads as RejectedPayloadRow[];

  beforeEach(async () => {
    t = await createTestApp();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    indexer = new EntityIndexerService(
      t.db,
      t.entityStore,
      { suppress: () => {} },
      { broadcast: () => {} },
      t.host,
      t.tagsService,
      t.rawReader,
    );
    // The same wiring `buildProjectContext` gives the project's core: the
    // indexer IS the register's reader.
    const discovery = createDiscoveryCore({
      reader: t.rawReader,
      db: t.db,
      host: t.host,
      serialization: new SerializationEngine(t.host),
      roots: [],
      projectDir: t.cwd,
      packageVersion: '0.0.0-test',
      upgradeRefusals: indexer,
    });
    const { server } = createReferenceToolsServer({
      pluginHost: t.host,
      tagsService: t.tagsService,
      referencesService: t.referencesService,
      discovery,
      ws: { broadcast: () => {} },
      entityStore: t.entityStore,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'rule17-test', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    warn.mockRestore();
    t.cleanup();
  });

  it('[ac:m19-rule17-rejected-payload-reported] check_consistency reports an entity refused by its payload upgrade in a row with its type, slug and reason', async () => {
    writeV2Ac('ac-refused-criterion', TOO_LONG);
    // A second type the chain refuses: `endpoint` v1 with no `method`, which is
    // required and has no default.
    fs.mkdirSync(path.dirname(fileOf('endpoint', 'get-no-method')), { recursive: true });
    fs.writeFileSync(
      fileOf('endpoint', 'get-no-method'),
      JSON.stringify({ slug: 'get-no-method', path: '/no-method', summary: null, description: null, linked_dtos: [], tags: [], ...stamp }, null, 2) + '\n',
    );
    await indexer.indexAll();
    // Refused, so out of the index and out of every entity read.
    expect(t.rawReader.getEntity('ac', 'ac-refused-criterion')).toBeNull();
    expect(t.rawReader.getEntity('endpoint', 'get-no-method')).toBeNull();

    const body = await report();
    const rows = rowsOf(body);
    expect(rows.map((r) => [r.type, r.slug])).toEqual([
      ['ac', 'ac-refused-criterion'],
      ['endpoint', 'get-no-method'],
    ]);
    for (const row of rows) {
      // Exactly the row the rule names: type, slug, path, versions, reason.
      expect(Object.keys(row).sort()).toEqual(['fromVersion', 'path', 'reason', 'slug', 'toVersion', 'type']);
      expect(row.reason).toEqual(expect.any(String));
      expect(row.reason.length).toBeGreaterThan(0);
    }
    expect(rows[0]).toMatchObject({ path: 'ac/ac-refused-criterion.json', fromVersion: 2, toVersion: 3 });
    expect(rows[1]).toMatchObject({ path: 'endpoint/get-no-method.json' });
    // A warning, counted in the full summary.
    expect((body.summary as { warnings: number }).warnings).toBeGreaterThanOrEqual(2);

    // Selecting the rule — by number or by name — keeps its rows and empties the rest.
    for (const rule of [17, 'rejected-payload']) {
      const only = await report({ rule });
      expect(rowsOf(only).map((r) => r.slug)).toEqual(['ac-refused-criterion', 'get-no-method']);
      expect(only.unreferencedEntities).toEqual([]);
    }
  });

  it('[ac:m19-rule17-rejected-payload-reported] the rule reads the store\'s register: a refused file it once reported drops out once its content is accepted, without a rebuild', async () => {
    writeV2Ac('ac-later-split', TOO_LONG);
    await indexer.indexAll();
    expect(rowsOf(await report()).map((r) => r.slug)).toEqual(['ac-later-split']);

    // The author splits the criterion through the store's own write path — no
    // watcher event, no chain run; the register expires the entry, and the
    // report, having no scan of its own, follows it.
    const res = await request(t.app).post('/api/acs').send({ slug: 'ac-later-split', title: 'the first half of the criterion' });
    expect(res.status).toBe(201);
    expect(rowsOf(await report())).toEqual([]);
  });

  it('[ac:m19-rule17-does-not-block-write] a rule-17 row does not block the write of another entity', async () => {
    writeV2Ac('ac-refused-blocker', TOO_LONG);
    await indexer.indexAll();
    const before = await report();
    expect(rowsOf(before).map((r) => r.slug)).toEqual(['ac-refused-blocker']);
    // The row is a warning, never an error.
    expect(rowsOf(await report({ severity: 'error' }))).toEqual([]);
    expect(rowsOf(await report({ severity: 'warning' })).map((r) => r.slug)).toEqual(['ac-refused-blocker']);

    // Another entity is written with the row standing in the report.
    const created = await request(t.app).post('/api/acs').send({ title: 'an unrelated criterion' });
    expect(created.status).toBe(201);
    const slug = (created.body.data as { slug: string }).slug;
    expect(t.rawReader.getEntity('ac', slug)).not.toBeNull();
    const patched = await request(t.app).patch(`/api/acs/${slug}`).send({ status: 'deprecated' });
    expect(patched.status).toBe(200);
    expect(patched.body.error).toBeUndefined();

    // And the refused entity's row is still there, unchanged.
    expect(rowsOf(await report())).toEqual(rowsOf(before));
  });

  it('[ac:ac-ac-v2-z-text-dluzszym-niz-500-znakow] an AC v2 with text longer than 500 characters appears in rejectedPayloads with the title limit as its reason', async () => {
    writeV2Ac('ac-glued-criteria', TOO_LONG);
    // A v2 AC within the bound upgrades and is not reported.
    writeV2Ac('ac-short-enough', 'the criterion fits the bound');
    await indexer.indexAll();
    expect(t.rawReader.getEntity('ac', 'ac-short-enough')).not.toBeNull();

    const rows = rowsOf(await report());
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ type: 'ac', slug: 'ac-glued-criteria', path: 'ac/ac-glued-criteria.json', fromVersion: 2, toVersion: 3 });
    // The reason is the `title` limit being exceeded: the length, the field, the bound.
    expect(row?.reason).toMatch(/600 characters/);
    expect(row?.reason).toMatch(/`title` is bounded at 500/);
    expect(row?.reason).toMatch(/refuses rather than truncating/);
  });

  it('[ac:m19-consistency-seventeen-rules] check_consistency runs all 17 rules', async () => {
    expect(CONSISTENCY_RULE_IDS).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
    writeV2Ac('ac-refused-seventeen', TOO_LONG);
    await indexer.indexAll();

    // Every rule of 1–17 is accepted, each by number; there is no 18th.
    for (let rule = 1; rule <= 17; rule++) {
      const { isError } = await call({ rule });
      expect(isError, `rule ${rule}`).toBe(false);
    }
    const eighteen = await call({ rule: 18 });
    expect(eighteen.isError).toBe(true);
    expect(eighteen.body.code).toBe('INVALID_ARGUMENT');
    expect(String(eighteen.body.hint ?? eighteen.body.message ?? '')).toMatch(/1–17/);

    // The unfiltered report carries the result of every rule: the bucket of each
    // of the 17 (rules 1, 5, 6 and 12 share `brokenReferences`).
    const body = await report();
    for (const bucket of [
      'brokenReferences',
      'orphanedEntityTags',
      'unreferencedEntities',
      'invalidTagReferences',
      'unanchoredHeadings',
      'brokenExtensionReferences',
      'brokenAcVerifies',
      'entitiesWithoutAcCoverage',
      'modulesWithoutAc',
      'duplicateAnchors',
      'tagsWithoutConsumer',
      'anchorLinesInCode',
      'unclosedCodeBlocks',
      'rejectedPayloads',
    ]) {
      expect(Array.isArray(body[bucket]), bucket).toBe(true);
    }
    // Rule 17 ran on this project and found its refused file.
    expect(rowsOf(body).map((r) => r.slug)).toEqual(['ac-refused-seventeen']);
  });
});
