/**
 * W13-11 (criterion 13.3-08, M29 `m29edge1` / `kqrmcy8f`, M13 `h1rio2i1`) — a
 * type that is not active keeps its files: a full rebuild neither rewrites,
 * deletes nor exports them, and the context build's timestamp backfill leaves
 * them alone too. Reactivating the type indexes them.
 *
 * Deactivation is modelled the way the host sees it after `consolidate` with its
 * plugin in `disabledPlugins`: the type stays AVAILABLE (its table, its files)
 * and drops out of `getEntity` / `listEntities`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { createTestApp, type TestApp } from '../../helpers/test-app.js';
import { EntityIndexerService } from '../../../src/server/services/entity-indexer.js';
import { backfillEntityTimestamps } from '../../../src/server/workspace/entity-timestamp-backfill.js';
import type { ProjectPluginHost } from '../../../src/server/core/plugin-host/types.js';
import type { SelfWriteSuppressor } from '../../../src/server/fs/sources.js';

const DROPPED = 'ac';
const ENTITIES_DIR = '.claude4spec/entities';

/** The project's host with `dropped` switched off — available, not active. */
function withoutType(host: ProjectPluginHost, dropped: string): ProjectPluginHost {
  return new Proxy(host, {
    get(target, prop) {
      if (prop === 'getEntity') {
        return (type: string) => (type === dropped ? null : target.getEntity(type));
      }
      if (prop === 'listEntities') {
        return () => target.listEntities().filter((m) => m.type !== dropped);
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

function indexerFor(t: TestApp, host: ProjectPluginHost): EntityIndexerService {
  return new EntityIndexerService(
    t.db,
    t.entityStore,
    { suppress: () => {} } as SelfWriteSuppressor,
    { broadcast: () => {} },
    host,
    t.tagsService,
    t.rawReader,
  );
}

/** Bytes and mtime of every file under `<entities>/<type>/`. */
function filesOf(t: TestApp, type: string): Map<string, { bytes: string; mtimeMs: number }> {
  const dir = path.join(t.entityStore.root, type);
  const out = new Map<string, { bytes: string; mtimeMs: number }>();
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    out.set(name, { bytes: fs.readFileSync(abs, 'utf-8'), mtimeMs: fs.statSync(abs).mtimeMs });
  }
  return out;
}

describe('[section:m29edge1] an inactive type across a full rebuild and its reactivation', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('[section:kqrmcy8f] deactivate → rebuild leaves the files byte-identical; reactivate → the entities are listed', async () => {
    const alpha = (await request(t.app).post('/api/acs').send({ title: 'alpha' }).expect(201)).body.data.slug as string;
    const beta = (await request(t.app).post('/api/acs').send({ title: 'beta' }).expect(201)).body.data.slug as string;
    // A sibling of an active type, so the rebuild has real work to do.
    await request(t.app).post('/api/dtos').send({ title: 'UserDto', fields: [] }).expect(201);
    await indexerFor(t, t.host).indexAll();

    // An entity file WITHOUT its timestamps — the one shape a context build
    // would rewrite (the timestamp backfill) if it touched inactive types.
    const legacy = 'legacy-ac';
    const template = t.entityStore.read(DROPPED, alpha) as Record<string, unknown>;
    const { createdAt: _c, updatedAt: _u, ...unstamped } = template;
    if ('slug' in unstamped) unstamped.slug = legacy;
    if ('title' in unstamped) unstamped.title = 'legacy ac';
    fs.writeFileSync(
      path.join(t.entityStore.root, DROPPED, `${legacy}.json`),
      JSON.stringify(unstamped, null, 2) + '\n',
    );

    const before = filesOf(t, DROPPED);
    expect([...before.keys()]).toEqual([`${alpha}.json`, `${beta}.json`, `${legacy}.json`].sort());
    // Let a rewrite, should one happen, show in the mtime as well as in the bytes.
    await new Promise((r) => setTimeout(r, 20));

    // Deactivate, then the context build's entity steps: backfill, full rebuild.
    const inactive = withoutType(t.host, DROPPED);
    const report = backfillEntityTimestamps(t.db, t.entityStore, t.cwd, ENTITIES_DIR, (type) => inactive.getEntity(type) != null);
    expect(report.written).toBe(0);
    await indexerFor(t, inactive).indexAll();
    // A second rebuild (the manual projection rebuild) changes nothing either.
    await indexerFor(t, inactive).indexAll();

    // No rewrite, no delete, no export: same names, same bytes, same mtime.
    const after = filesOf(t, DROPPED);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, file] of before) {
      expect(after.get(name)?.bytes, `${name} rewritten while its type was inactive`).toBe(file.bytes);
      expect(after.get(name)?.mtimeMs, `${name} touched while its type was inactive`).toBe(file.mtimeMs);
    }
    // Not indexed while inactive — no orphan rows.
    expect(t.rawReader.listSlugs(DROPPED)).toEqual([]);
    // The active type was rebuilt as usual.
    expect(t.rawReader.listSlugs('dto')).toHaveLength(1);

    // Reactivate: the build with the type back in the set indexes the files.
    await indexerFor(t, t.host).indexAll();
    expect(t.rawReader.listSlugs(DROPPED).sort()).toEqual([alpha, beta, legacy].sort());
    const listed = await request(t.app).get(`/api/entities/${DROPPED}/list`).expect(200);
    const slugs = (listed.body.items as Array<{ slug: string }>).map((i) => i.slug).sort();
    expect(slugs).toEqual([alpha, beta, legacy].sort());
  });

  it('the timestamp backfill stamps an inactive type only once it is active again', () => {
    fs.mkdirSync(path.join(t.entityStore.root, DROPPED), { recursive: true });
    const abs = path.join(t.entityStore.root, DROPPED, 'unstamped.json');
    fs.writeFileSync(abs, JSON.stringify({ slug: 'unstamped', title: 'unstamped' }, null, 2) + '\n');
    const bytes = fs.readFileSync(abs, 'utf-8');

    const inactive = withoutType(t.host, DROPPED);
    const off = backfillEntityTimestamps(t.db, t.entityStore, t.cwd, ENTITIES_DIR, (type) => inactive.getEntity(type) != null);
    expect(off.written).toBe(0);
    expect(fs.readFileSync(abs, 'utf-8')).toBe(bytes);

    const on = backfillEntityTimestamps(t.db, t.entityStore, t.cwd, ENTITIES_DIR, (type) => t.host.getEntity(type) != null);
    expect(on.written).toBe(1);
    expect(fs.readFileSync(abs, 'utf-8')).not.toBe(bytes);
  });
});
