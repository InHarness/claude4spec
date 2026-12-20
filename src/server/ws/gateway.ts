import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { GuardVerdict } from '../http/host-origin-guard.js';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ProjectDisposedReason, WsEvent } from '../../shared/types.js';
import { dispatchByScope, type WsEventAddress } from './event-scope.js';

/**
 * Does this workspace know the project? Injected rather than imported: the
 * gateway is built before any registry lookup is bound (see `startServer`), and
 * membership must be re-read per upgrade — a project registered while the
 * process runs has to become connectable without a restart.
 */
export type ProjectIsRegistered = (projectId: string) => boolean;

/**
 * M31: per-project rooms. Clients connect with `/ws?project=<id>` (the SPA
 * reads the id from `window.__C4S_PROJECT__`); a missing/empty param is
 * refused — there is no process-wide broadcast channel anymore.
 *
 * The id is a TRANSPORT ADDRESS here, exactly as in the `/api/projects/:id`
 * prefix: resolved by id alone, never by display name. The upgrade used to
 * accept any non-empty string and open a room for it, which made the same key
 * mean two different things on two transports — HTTP answered
 * `404 PROJECT_NOT_IN_WORKSPACE` for a project this channel happily served. It
 * was harmless only because rooms are written to exclusively by services that
 * already hold a context, i.e. by accident of who emits rather than by the
 * check that was missing.
 */
/**
 * Refuse an upgrade with a complete, well-formed HTTP response.
 *
 * Two things here are load-bearing, and the bare
 * `socket.write('HTTP/1.1 404 Not Found\\r\\n\\r\\n')` this replaces had neither.
 *
 * `Connection: close` plus a zero-length body makes the response parseable as a
 * finished message. Without them a browser is entitled to treat the reply as
 * truncated when the socket is destroyed in the same tick — Chrome reports the
 * generic "WebSocket is closed before the connection is established" and fires
 * no handshake-response event at all, so a rejected upgrade is indistinguishable
 * in DevTools from a client-side abort. That cost real debugging time on this
 * very release.
 *
 * And it LOGS. The refusal is a decision this server made about a client's
 * request; leaving no trace of it meant the only place the 404 existed was the
 * browser's own error text, where it did not say 404.
 */
function rejectUpgrade(
  socket: { write: (s: string) => unknown; destroy: () => unknown },
  status: number,
  statusText: string,
  reason: string,
): void {
  console.warn(`[ws] upgrade rejected ${status} — ${reason}`);
  socket.write(
    `HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
  socket.destroy();
}

export class WsGateway {
  private wss: WebSocketServer;
  private rooms = new Map<string, Set<WebSocket>>();

  /**
   * `guard` (2.1.0): the Host allowlist + Origin check shared with the HTTP
   * side (`host-origin-guard.ts`). It runs FIRST — before `?project` is read —
   * and a refused upgrade never joins any room.
   */
  constructor(
    server: HttpServer,
    isRegistered?: ProjectIsRegistered,
    guard?: (req: IncomingMessage) => GuardVerdict,
  ) {
    this.wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '', 'http://localhost');
      if (url.pathname !== '/ws') return;
      const verdict = guard ? this.checkGuard(guard, req) : undefined;
      if (verdict && !verdict.ok) {
        rejectUpgrade(socket, verdict.status, verdict.status === 400 ? 'Bad Request' : 'Forbidden', verdict.message);
        return;
      }
      const projectId = url.searchParams.get('project');
      if (!projectId) {
        rejectUpgrade(socket, 400, 'Bad Request', 'missing ?project');
        return;
      }
      /**
       * Rejected at UPGRADE with an HTTP status, not accepted and then closed
       * with a WS code — the same shape as the missing-param case just above,
       * which is this file's only precedent. `404` rather than `400` because
       * the request is well-formed and the project is simply not here, which is
       * the distinction `PROJECT_NOT_IN_WORKSPACE` draws on the HTTP side.
       */
      if (isRegistered && !this.isMember(isRegistered, projectId)) {
        rejectUpgrade(socket, 404, 'Not Found', `project '${projectId}' not in workspace`);
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        let room = this.rooms.get(projectId);
        if (!room) {
          room = new Set<WebSocket>();
          this.rooms.set(projectId, room);
        }
        room.add(ws);
        ws.on('close', () => {
          room.delete(ws);
          if (room.size === 0) this.rooms.delete(projectId);
        });
        this.send(ws, { kind: 'hello', ts: Date.now() });
      });
    });
  }

  /**
   * The Host/Origin guard reads the live workspace record — the same registry
   * read `isMember` guards below, and the same `upgrade` listener nothing can
   * catch. Fails CLOSED for the same reason.
   */
  private checkGuard(guard: (req: IncomingMessage) => GuardVerdict, req: IncomingMessage): GuardVerdict {
    try {
      return guard(req);
    } catch (err) {
      console.warn('[ws] host/origin check failed, rejecting upgrade:', err);
      return { ok: false, status: 403, code: 'HOST_NOT_ALLOWED', message: 'host/origin check failed' };
    }
  }

  /**
   * The membership predicate, called where NOTHING can catch it.
   *
   * Its real implementation reads the workspace registry, which THROWS rather
   * than answering false on invalid JSON, on an unreadable `~/.claude4spec`,
   * and on a `$schemaVersion` newer than this build. The HTTP side makes the
   * identical call inside an Express handler, so those surface as a 500; here
   * the call sits in a `server.on('upgrade')` listener, and this process
   * installs no `uncaughtException` handler — a hand-edited registry file plus
   * the client's reconnect loop would take the server down.
   *
   * Fails CLOSED: membership that cannot be established is not membership. The
   * client sees the same 404 it would get for an unknown project and retries,
   * which is recoverable in a way a dead process is not.
   */
  private isMember(isRegistered: ProjectIsRegistered, projectId: string): boolean {
    try {
      return isRegistered(projectId);
    } catch (err) {
      console.warn(`[ws] membership check failed for '${projectId}', rejecting upgrade:`, err);
      return false;
    }
  }

  /**
   * M49 (`7xmafzkd`, `l4wsroom`): send `event` to the rooms its scope in the
   * event registry (`event-scope.ts`) names for `address` — the room of the
   * source project, every room, or the rooms of the projects of the
   * repository. Every emission path (`ProjectWsEmitter`, the M40 room
   * broadcaster, the `git:status-changed` fan-out via `emitToRepoRooms`) goes
   * through here.
   */
  emit(event: WsEvent, address: WsEventAddress): void {
    dispatchByScope(this, event, address);
  }

  /**
   * The `project-room` primitive: the sockets of `projectId`'s room only. A
   * socket whose `send` throws is logged and skipped — it never keeps the event
   * from the other sockets of the room, nor (through `dispatchByScope`) from the
   * other rooms of a multi-room scope.
   */
  broadcast(projectId: string, event: WsEvent): void {
    const room = this.rooms.get(projectId);
    if (!room) return;
    const payload = JSON.stringify(event);
    for (const ws of room) {
      if (ws.readyState !== ws.OPEN) continue;
      try {
        ws.send(payload);
      } catch (err) {
        console.warn(
          `[ws] ${event.kind} send to a socket of room '${projectId}' failed:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  /**
   * 2.1.22 (M49 `l4wsroom`, M40 `kc23agex`): an event WITHOUT a source project —
   * one from a `scope: 'process'` mount such as the base plugin pool — goes to
   * EVERY room in the map, each project's room separately. The convention
   * "every WS event is addressed to a project room" holds: there is no channel
   * outside the rooms, a process event simply reaches the room of every project.
   *
   * Every room the gateway holds, not only projects with a live context: a tab
   * whose project context is retired or not yet built is still a tab on that
   * project, and the shared resource changed for it too.
   */
  broadcastToEveryRoom(event: WsEvent): void {
    for (const projectId of [...this.rooms.keys()]) this.broadcast(projectId, event);
  }

  /** Project ids that currently hold a room (at least one connected socket). */
  roomIds(): string[] {
    return [...this.rooms.keys()];
  }

  /**
   * M31 dispose: notify the room its project context is gone, then close all
   * sockets. The SPA reacts to `project:disposed` (e.g. full reload).
   *
   * 2.1.16 (M50 `8h2a734u`): a `reason` rides on the event — the SPA keeps the
   * page for `activation-changed` instead of reloading.
   */
  closeRoom(projectId: string, reason?: ProjectDisposedReason): void {
    const room = this.rooms.get(projectId);
    if (!room) return;
    const event: WsEvent = reason ? { kind: 'project:disposed', reason } : { kind: 'project:disposed' };
    const payload = JSON.stringify(event);
    for (const ws of room) {
      if (ws.readyState === ws.OPEN) ws.send(payload);
      ws.close();
    }
    this.rooms.delete(projectId);
  }

  private send(ws: WebSocket, event: WsEvent): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  }

  async close(): Promise<void> {
    for (const room of this.rooms.values()) {
      for (const ws of room) ws.close();
    }
    this.rooms.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
