/**
 * M49 `7xmafzkd` / `l4wsroom` — the event registry with its scope column.
 *
 * An event of scope `pokój projektu` reaches only the connections of its own
 * project's room; every `WsEvent` kind has a registry entry. Real `WsGateway`
 * on a real HTTP server, real `ws` clients, emission through the per-project
 * `ProjectWsEmitter` exactly as services do.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { WebSocket } from 'ws';
import { WsGateway } from './gateway.js';
import { ProjectWsEmitter, emitToRepoRooms } from './project-emitter.js';
import { WS_EVENT_SCOPES, scopeOf, type WsEventKind } from './event-scope.js';
import type { WsEvent } from '../../shared/types.js';

interface Client {
  ws: WebSocket;
  received: WsEvent[];
}

/** Every `kind` of `WsEvent` — a `Record` over the union, so a new kind fails to compile here until listed. */
const ALL_KINDS: Record<WsEventKind, true> = {
  'file:changed': true,
  'entity:changed': true,
  'projection:stale': true,
  'index:status-changed': true,
  'entity:indexed': true,
  'tag:changed': true,
  'section:indexed': true,
  'todos:changed': true,
  'pageLinks:changed': true,
  'page:renamed': true,
  'plan:updated': true,
  'sidebar:accordions-changed': true,
  'git:status-changed': true,
  'thread:changed': true,
  'thread:attention': true,
  'release:created': true,
  'release:updated': true,
  'pages:frontmatter-changed': true,
  'briefs:changed': true,
  'patches:changed': true,
  'plans:changed': true,
  hello: true,
  'project:disposed': true,
  'plugin:reloaded': true,
};

describe('M49 — WS event registry: scope per kind', () => {
  let server: Server | null = null;
  let gateway: WsGateway | null = null;
  const clients: Client[] = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await gateway?.close();
    gateway = null;
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  const start = async (): Promise<void> => {
    server = createServer();
    gateway = new WsGateway(server, () => true);
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  };

  const connect = async (projectId: string): Promise<Client> => {
    const port = (server!.address() as { port: number }).port;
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

  const settle = async (): Promise<void> => {
    await Promise.all(
      clients.filter((c) => c.ws.readyState === WebSocket.OPEN).map(
        (c) =>
          new Promise<void>((resolve) => {
            c.ws.once('pong', () => resolve());
            c.ws.ping();
          }),
      ),
    );
  };

  it('[ac:ac-zdarzenie-wyslane-przez-powierzchnie] a project-room event (entity:changed, thread:changed, …) sent for project A reaches the sockets of room A and none of room B', async () => {
    await start();
    const a1 = await connect('proj-a');
    const a2 = await connect('proj-a');
    const b = await connect('proj-b');

    const events: WsEvent[] = [
      { kind: 'entity:changed', entityType: 'endpoint', slug: 'get-users', action: 'update' },
      { kind: 'thread:changed', threadId: 't-1', change: 'turn-settled' },
      { kind: 'tag:changed', slug: 'auth', action: 'create' },
      { kind: 'plan:updated', planPath: 'plans/p.md', threadId: null, version: 2, changedBy: 'agent' },
      { kind: 'index:status-changed', projection: 'entities', state: 'fresh' },
      { kind: 'sidebar:accordions-changed', rootId: 'pages' },
      { kind: 'file:changed', event: 'change', path: 'x.md', rootId: 'pages', origin: 'server' },
      { kind: 'git:status-changed', headChanged: true },
    ];
    for (const ev of events) expect(scopeOf(ev.kind)).toBe('project-room');

    const emitter = new ProjectWsEmitter(gateway!, 'proj-a');
    for (const ev of events) emitter.broadcast(ev);
    await settle();

    expect(a1.received).toEqual(events);
    expect(a2.received).toEqual(events);
    expect(b.received).toEqual([]);
  });

  it('[ac:ac-zdarzenie-wyslane-przez-powierzchnie] gateway.emit with a project origin addresses only the source project room', async () => {
    await start();
    const a = await connect('proj-a');
    const b = await connect('proj-b');

    const ev: WsEvent = { kind: 'thread:changed', threadId: 't-9', change: 'read' };
    gateway!.emit(ev, { origin: 'project', projectId: 'proj-b' });
    await settle();

    expect(b.received).toEqual([ev]);
    expect(a.received).toEqual([]);
  });

  it('a process-mount file:changed reaches every room; a repository git:status-changed reaches each repository room once and no other', async () => {
    await start();
    const a = await connect('proj-a');
    const b = await connect('proj-b');
    const c = await connect('proj-c');

    const file: WsEvent = { kind: 'file:changed', event: 'add', path: 'p.json', rootId: 'plugins', origin: 'external' };
    gateway!.emit(file, { origin: 'process-mount' });
    const status: WsEvent = { kind: 'git:status-changed', headChanged: false };
    emitToRepoRooms(
      [new ProjectWsEmitter(gateway!, 'proj-a'), new ProjectWsEmitter(gateway!, 'proj-b'), new ProjectWsEmitter(gateway!, 'proj-a')],
      status,
    );
    await settle();

    expect(a.received).toEqual([file, status]);
    expect(b.received).toEqual([file, status]);
    expect(c.received).toEqual([file]);
  });

  it('[ac:ac-zdarzenie-o-zasiegu-kazdy-pokoj-docie] a thread:attention emitted from project A reaches room A once and room B once, carrying project A in the payload', async () => {
    await start();
    const a = await connect('proj-a');
    const b = await connect('proj-b');

    expect(scopeOf('thread:attention')).toBe('every-room');
    const ev: WsEvent = {
      kind: 'thread:attention',
      projectId: 'proj-a',
      projectName: 'Project A',
      threadId: 't-1',
      title: 'Rozmowa',
      awaitingInput: true,
      settledAt: '2026-12-19T10:00:00.000Z',
      planPath: null,
      briefPath: 'briefs/b.md',
      patchPath: null,
    };
    new ProjectWsEmitter(gateway!, 'proj-a').broadcast(ev);
    await settle();

    expect(a.received).toEqual([ev]);
    expect(b.received).toEqual([ev]);
    const [atB] = b.received;
    expect(atB?.kind === 'thread:attention' && atB.projectId).toBe('proj-a');
  });

  it('every WsEvent kind has a scope entry in the registry, with the scopes of M49 7xmafzkd', () => {
    const kinds = Object.keys(ALL_KINDS).sort();
    expect(Object.keys(WS_EVENT_SCOPES).sort()).toEqual(kinds);
    for (const kind of kinds) {
      expect(['project-room', 'repo-project-rooms', 'every-room']).toContain(WS_EVENT_SCOPES[kind as WsEventKind].scope);
    }
    for (const kind of [
      'entity:changed',
      'tag:changed',
      'plan:updated',
      'index:status-changed',
      'sidebar:accordions-changed',
      'thread:changed',
      'file:changed',
      'git:status-changed',
    ] as const) {
      expect(scopeOf(kind, 'project')).toBe('project-room');
    }
    expect(scopeOf('file:changed', 'process-mount')).toBe('every-room');
    expect(scopeOf('git:status-changed', 'repo-operation')).toBe('repo-project-rooms');
    expect(scopeOf('thread:attention', 'project')).toBe('every-room');
  });
});
