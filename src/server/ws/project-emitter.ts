import type { WsEvent } from '../../shared/types.js';
import type { WsGateway } from './gateway.js';

/**
 * M31: the broadcast surface consumed by services/indexers/routes. Pre-M31
 * they held the process-wide WsGateway; now they hold a per-project emitter,
 * so `file:changed`, `entity:indexed`, `plan:updated`, … reach only the
 * source project's room. Signature-compatible: `broadcast(event)`.
 */
export interface WsEmitter {
  broadcast(event: WsEvent): void;
}

export class ProjectWsEmitter implements WsEmitter {
  constructor(
    readonly gateway: WsGateway,
    readonly projectId: string,
  ) {}

  /**
   * M49 (`7xmafzkd`): emitted by a service of this project — the rooms come
   * from the event's scope in the registry: `pokój projektu` → this project's
   * room only; `każdy pokój` (`thread:attention`) → the room of every project,
   * this one included, one copy each.
   */
  broadcast(event: WsEvent): void {
    this.gateway.emit(event, { origin: 'project', projectId: this.projectId });
  }
}

/**
 * M49 (`7xmafzkd`, `l4wsroom`): `event` after a REPOSITORY operation, to the
 * rooms of the projects whose emitters are given (the projects lying in the
 * operation's repository, resolved by the caller). The rooms come from the
 * registry scope of the kind for `origin: 'repo-operation'` —
 * `pokoje projektów repozytorium` for `git:status-changed`: one copy per room,
 * in the order given. An emitter that is not a project's (a test double) gets
 * the event through its own `broadcast`.
 */
export function emitToRepoRooms(emitters: ReadonlyArray<WsEmitter | null | undefined>, event: WsEvent): void {
  const byGateway = new Map<WsGateway, string[]>();
  for (const emitter of emitters) {
    if (!emitter) continue;
    if (emitter instanceof ProjectWsEmitter) {
      const ids = byGateway.get(emitter.gateway) ?? [];
      ids.push(emitter.projectId);
      byGateway.set(emitter.gateway, ids);
      continue;
    }
    try {
      emitter.broadcast(event);
    } catch (err) {
      console.warn(`[ws] ${event.kind} broadcast failed:`, err instanceof Error ? err.message : String(err));
    }
  }
  for (const [gateway, repoProjectIds] of byGateway) {
    try {
      gateway.emit(event, { origin: 'repo-operation', repoProjectIds });
    } catch (err) {
      console.warn(`[ws] ${event.kind} broadcast failed:`, err instanceof Error ? err.message : String(err));
    }
  }
}
