import type { WsEvent } from '../../shared/types.js';
import type { WsGateway } from './gateway.js';
import { dispatchByScope, type ScopeRooms, type WsEventAddress } from './event-scope.js';

/**
 * Test support: a gateway double over bare room primitives (typically a
 * `broadcast` spy). Its `emit` dispatches by the registry exactly as
 * `WsGateway.emit` does, so a test observing `broadcast(projectId, event)`
 * sees the rooms the event's scope names — the same path production takes.
 */
export function roomsGateway(rooms: ScopeRooms): WsGateway {
  const gateway = {
    broadcast: (projectId: string, event: WsEvent) => rooms.broadcast(projectId, event),
    broadcastToEveryRoom: rooms.broadcastToEveryRoom
      ? (event: WsEvent) => rooms.broadcastToEveryRoom!(event)
      : undefined,
    roomIds: rooms.roomIds ? () => rooms.roomIds!() : undefined,
    emit: (event: WsEvent, address: WsEventAddress) => dispatchByScope(rooms, event, address),
  };
  return gateway as unknown as WsGateway;
}
