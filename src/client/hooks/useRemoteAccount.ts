import { useQuery } from '@tanstack/react-query';
import { remoteAccountApi } from '../lib/api.js';

/**
 * M24: remote-account identity for the User card of `/workspace/settings`
 * (2.1.142, M24 `m26usec`). Query key `["remote-account"]` — invalidated/seeded
 * by that card after login/logout.
 */
export function useRemoteAccount() {
  return useQuery({
    queryKey: ['remote-account'],
    queryFn: () => remoteAccountApi.get(),
  });
}
