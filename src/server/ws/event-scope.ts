import type { WsEvent } from '../../shared/types.js';

/**
 * M49 (`7xmafzkd`, `l4wsroom`): the REGISTRY of WebSocket events — the one
 * place that says to which rooms an event goes. Its "Zasięg" column, per kind:
 *
 * - `project-room` (`pokój projektu`, the default) — only the sockets of the
 *   source project's room;
 * - `repo-project-rooms` (`pokoje projektów repozytorium`) — the room of every
 *   project of the workspace whose repository root is the operation's, one copy
 *   per room, the same payload;
 * - `every-room` (`każdy pokój`) — the room of every project in the gateway's
 *   map, each separately.
 *
 * The gateway reads the scope from here, never from a list of its own; an
 * emitting module does not declare the scope of its event a second time.
 */
export type WsEventScope = 'project-room' | 'repo-project-rooms' | 'every-room';

export type WsEventKind = WsEvent['kind'];

/**
 * Where an emission comes from — the registry may give one kind a different
 * scope per origin:
 *
 * - `project` — a service of a project context (its `ProjectWsEmitter`, a
 *   `context:<id>` mount);
 * - `process-mount` — a mount of `scope: 'process'` (M40 `kc23agex`): an event
 *   WITHOUT a source project;
 * - `repo-operation` — a git operation on a repository shared by the projects
 *   of the workspace (fetch, sync, push from the GIT page, the commit of the
 *   workspace composition).
 */
export type WsEventOrigin = 'project' | 'process-mount' | 'repo-operation';

export interface WsEventScopeEntry {
  /** Scope of the kind emitted by a project (`origin: 'project'`). */
  readonly scope: WsEventScope;
  /**
   * Scope of the kind from a process mount. Omitted: `every-room` — an event
   * without a source project has no project room of its own.
   */
  readonly processMount?: WsEventScope;
  /** Scope of the kind after a repository operation. Omitted: `scope`. */
  readonly repoOperation?: WsEventScope;
}

/**
 * The registry: an entry for EVERY variant of `WsEvent` (the mapped type makes
 * a missing kind a compile error).
 */
export const WS_EVENT_SCOPES: { readonly [K in WsEventKind]: WsEventScopeEntry } = {
  'file:changed': { scope: 'project-room', processMount: 'every-room' },
  'entity:changed': { scope: 'project-room' },
  'projection:stale': { scope: 'project-room' },
  'index:status-changed': { scope: 'project-room' },
  'entity:indexed': { scope: 'project-room' },
  'tag:changed': { scope: 'project-room' },
  'section:indexed': { scope: 'project-room' },
  'todos:changed': { scope: 'project-room' },
  'pageLinks:changed': { scope: 'project-room' },
  'page:renamed': { scope: 'project-room' },
  'plan:updated': { scope: 'project-room' },
  'sidebar:accordions-changed': { scope: 'project-room' },
  'git:status-changed': { scope: 'project-room', repoOperation: 'repo-project-rooms' },
  'thread:changed': { scope: 'project-room' },
  // M49 `7xmafzkd`: from a project, to the room of EVERY project — the payload
  // names the source project.
  'thread:attention': { scope: 'every-room' },
  'release:created': { scope: 'project-room' },
  'release:updated': { scope: 'project-room' },
  'pages:frontmatter-changed': { scope: 'project-room' },
  'briefs:changed': { scope: 'project-room' },
  'patches:changed': { scope: 'project-room' },
  'plans:changed': { scope: 'project-room' },
  hello: { scope: 'project-room' },
  'project:disposed': { scope: 'project-room' },
  'plugin:reloaded': { scope: 'project-room', processMount: 'every-room' },
};

/** The scope of `kind` emitted from `origin`, read from the registry. */
export function scopeOf(kind: WsEventKind, origin: WsEventOrigin = 'project'): WsEventScope {
  const entry: WsEventScopeEntry | undefined = WS_EVENT_SCOPES[kind];
  if (!entry) return origin === 'process-mount' ? 'every-room' : 'project-room';
  if (origin === 'process-mount') return entry.processMount ?? 'every-room';
  if (origin === 'repo-operation') return entry.repoOperation ?? entry.scope;
  return entry.scope;
}

/**
 * The address of one emission: its origin, its source project (none for a
 * process mount) and — for a repository operation — the projects lying in the
 * repository (the caller resolves them; the gateway does not know repositories).
 */
export interface WsEventAddress {
  readonly origin?: WsEventOrigin;
  readonly projectId?: string;
  readonly repoProjectIds?: readonly string[];
}

/** The room primitives the scope dispatch writes through. */
export interface ScopeRooms {
  /** Send to the sockets of ONE project's room. */
  broadcast(projectId: string, event: WsEvent): void;
  /** Send to every room the gateway holds, each separately. */
  broadcastToEveryRoom?(event: WsEvent): void;
  /** The project ids holding a room — the fallback of `every-room`. */
  roomIds?(): string[];
}

/**
 * One room's send, isolated: a failure in one room (a socket whose `send`
 * throws) never keeps the event from the other rooms of a multi-room scope —
 * the independence the per-peer fan-out of `git:status-changed` had.
 */
function sendToRoom(rooms: ScopeRooms, projectId: string, event: WsEvent): void {
  try {
    rooms.broadcast(projectId, event);
  } catch (err) {
    console.warn(
      `[ws] ${event.kind} broadcast to room '${projectId}' failed:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Send `event` to the rooms its registry scope names for `address`:
 * `project-room` → `broadcast(projectId)`; `every-room` → every room;
 * `repo-project-rooms` → the room of each project of the repository (the
 * source project first), one copy per room.
 */
export function dispatchByScope(rooms: ScopeRooms, event: WsEvent, address: WsEventAddress): void {
  const scope = scopeOf(event.kind, address.origin ?? (address.projectId === undefined ? 'process-mount' : 'project'));
  switch (scope) {
    case 'project-room': {
      if (address.projectId === undefined) {
        console.warn(`[ws] '${event.kind}' has scope project-room but no source project — not sent`);
        return;
      }
      rooms.broadcast(address.projectId, event);
      return;
    }
    case 'every-room': {
      if (rooms.broadcastToEveryRoom) {
        rooms.broadcastToEveryRoom(event);
        return;
      }
      for (const id of rooms.roomIds?.() ?? []) sendToRoom(rooms, id, event);
      return;
    }
    case 'repo-project-rooms': {
      const ids = new Set<string>();
      if (address.projectId !== undefined) ids.add(address.projectId);
      for (const id of address.repoProjectIds ?? []) ids.add(id);
      for (const id of ids) sendToRoom(rooms, id, event);
      return;
    }
  }
}
