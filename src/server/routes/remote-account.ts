import { Router } from 'express';
import type { RemoteAuthService } from '../services/remote-auth.js';
import { errorHandler } from './errors.js';

/**
 * M24 Remote Account — own router `/api/workspace/remote-account/*` (2.1.142,
 * M24 `vzzlu2qz`): mounted once per process under the workspace prefix, not
 * under a project's — the routes' subject is the workspace's account session,
 * one for all its projects (precedent M31 L4). Deviates from the L4
 * `/api/{type}s/*` convention because M24 is not an M13 entity plugin. Login is
 * a human action; there is no agent/MCP path here. Never exposes
 * `access_token`, and the device flow's `device_code` stays server-side.
 */
export function remoteAccountRouter(remote: RemoteAuthService): Router {
  const router = Router();

  // GET /api/workspace/remote-account — the User card's identity; `{ connected: false }` without a session.
  router.get('/', (_req, res, next) => {
    try {
      res.json(remote.getCurrentAccount());
    } catch (err) {
      next(err);
    }
  });

  // POST /api/workspace/remote-account/login/start — initiate device flow (no body).
  router.post('/login/start', async (_req, res, next) => {
    try {
      res.json(await remote.startDeviceFlow());
    } catch (err) {
      next(err);
    }
  });

  // POST /api/workspace/remote-account/login/poll — poll status; 400 NO_ACTIVE_FLOW if none.
  router.post('/login/poll', async (_req, res, next) => {
    try {
      res.json(await remote.pollDeviceFlow());
    } catch (err) {
      next(err);
    }
  });

  // POST /api/workspace/remote-account/logout — deletes the workspace's session record of the current
  // effective address only; a session issued elsewhere stays (idempotent).
  router.post('/logout', (_req, res, next) => {
    try {
      res.json(remote.logout());
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
