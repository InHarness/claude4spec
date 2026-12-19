/**
 * W13-07 — criterion 13.3-04 (M29 `m29idx001`, `m29l10001`).
 *
 * Reindexing an entity emits `{ kind: 'entity:indexed', type, slug }` — that
 * shape and nothing more — to the WS room of the entity's project only. Two
 * projects, each with its own `EntityIndexerService` (one per `ProjectContext`,
 * zero shared state) wired to its own `ProjectWsEmitter` over ONE real
 * `WsGateway`, with real `ws` clients joined to each project's room.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import Database from 'better-sqlite3';
import { WebSocket } from 'ws';
import { EntityIndexerService } from './entity-indexer.js';
import { WsGateway } from '../ws/gateway.js';
import { ProjectWsEmitter } from '../ws/project-emitter.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { EntityStore } from './entity-store.js';
import type { TagsService } from './tags.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { WsEvent } from '../../shared/types.js';

interface Client {
  ws: WebSocket;
  received: WsEvent[];
}

const GADGET = { type: 'gadget', table: 'gadget' };

function host(): PluginHost {
  return {
    listAvailable: () => [GADGET],
    listEntities: () => [GADGET],
    getAvailable: (t: string) => (t === 'gadget' ? GADGET : null),
    getEntity: (t: string) => (t === 'gadget' ? GADGET : null),
    restore: () => ({ op: 'created', entity: {} }),
  } as unknown as PluginHost;
}

function store(): EntityStore {
  return {
    root: '/tmp/entities',
    listType: () => [],
    isTagsFile: () => false,
    parseRelPath: (relPath: string) => {
      const m = /^([^/]+)\/([^/]+)\.json$/.exec(relPath);
      return m ? { type: m[1], slug: m[2] } : null;
    },
    read: (_type: string, slug: string) => ({ slug }),
    relPathFor: (type: string, slug: string) => `${type}/${slug}.json`,
    hashOf: () => null,
  } as unknown as EntityStore;
}

describe('M29 entity:indexed — event shape and project-room scoping (13.3-04)', () => {
  let server: Server;
  let gateway: WsGateway;
  const dbs: Database.Database[] = [];
  const clients: Client[] = [];
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    server = createServer();
    gateway = new WsGateway(server, () => true);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await gateway.close();
    await new Promise<void>((r) => server.close(() => r()));
    for (const db of dbs.splice(0)) db.close();
    warn.mockRestore();
  });

  /** One project's indexer: its own db, its own emitter bound to its room. */
  const indexerFor = (projectId: string): { indexer: EntityIndexerService; db: Database.Database } => {
    const db = new Database(':memory:');
    dbs.push(db);
    db.exec(`
      CREATE TABLE tag (slug TEXT PRIMARY KEY, name TEXT, color TEXT, description TEXT);
      CREATE TABLE entity_tag (entity_type TEXT, entity_slug TEXT, tag_slug TEXT);
      CREATE TABLE gadget (slug TEXT PRIMARY KEY);
    `);
    const indexer = new EntityIndexerService(
      db,
      store(),
      { suppress: () => {} } as SelfWriteSuppressor,
      new ProjectWsEmitter(gateway, projectId),
      host(),
      { assignTags: vi.fn(), listAll: () => [] } as unknown as TagsService,
      {} as RawEntityReader,
    );
    return { indexer, db };
  };

  const connect = async (projectId: string): Promise<Client> => {
    const port = (server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?project=${encodeURIComponent(projectId)}`);
    const client: Client = { ws, received: [] };
    clients.push(client);
    await new Promise<void>((resolve, reject) => {
      ws.on('message', (raw) => {
        const ev = JSON.parse(String(raw)) as WsEvent;
        if (ev.kind === 'hello') resolve();
        else client.received.push(ev);
      });
      ws.on('error', reject);
    });
    return client;
  };

  /** A ping/pong round-trip per socket orders after every earlier frame. */
  const settle = async (): Promise<void> => {
    await Promise.all(
      clients
        .filter((c) => c.ws.readyState === WebSocket.OPEN)
        .map((c) => new Promise<void>((resolve) => {
          c.ws.once('pong', () => resolve());
          c.ws.ping();
        })),
    );
  };

  it('[section:m29idx001] reindexing an entity of project A emits { kind, type, slug } to A’s room only, never to B’s', async () => {
    const a = indexerFor('proj-a');
    indexerFor('proj-b');
    const tabA = await connect('proj-a');
    const tabB = await connect('proj-b');

    a.indexer.onChange({} as never, 'entities', 'gadget/g-1.json');
    await settle();

    expect(tabA.received).toEqual([{ kind: 'entity:indexed', type: 'gadget', slug: 'g-1' }]);
    expect(tabB.received).toEqual([]);
  });

  it('[section:m29l10001] each project’s reindex reaches its own room — two projects, two independent indexers', async () => {
    const a = indexerFor('proj-a');
    const b = indexerFor('proj-b');
    const tabA1 = await connect('proj-a');
    const tabA2 = await connect('proj-a');
    const tabB = await connect('proj-b');

    a.indexer.onChange({} as never, 'entities', 'gadget/from-a.json');
    b.indexer.onChange({} as never, 'entities', 'gadget/from-b.json');
    await settle();

    for (const tab of [tabA1, tabA2]) {
      expect(tab.received).toEqual([{ kind: 'entity:indexed', type: 'gadget', slug: 'from-a' }]);
    }
    expect(tabB.received).toEqual([{ kind: 'entity:indexed', type: 'gadget', slug: 'from-b' }]);
  });

  it('[section:m29idx001] removing an entity’s row on unlink emits the same { kind, type, slug } to its project’s room only', async () => {
    const b = indexerFor('proj-b');
    indexerFor('proj-a');
    b.db.prepare(`INSERT INTO gadget (slug) VALUES ('gone')`).run();
    const tabA = await connect('proj-a');
    const tabB = await connect('proj-b');

    await b.indexer.onUnlink({} as never, 'entities', 'gadget/gone.json');
    await settle();

    expect(b.db.prepare(`SELECT COUNT(*) AS c FROM gadget`).get()).toEqual({ c: 0 });
    expect(tabB.received).toEqual([{ kind: 'entity:indexed', type: 'gadget', slug: 'gone' }]);
    expect(tabA.received).toEqual([]);
  });
});
