import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../lib/api-core.js';
import { bodyOf } from '../lib/artifact-frontmatter.js';
import { patchesApi, toPatchArtifactView, type PatchDetailResponse } from '../lib/patches-api.js';
import { beginOwnWrite } from '../lib/own-writes.js';
import { artifactThreadsKey } from './useArtifactThreads.js';
import { artifactVersionsKey } from './useArtifactVersions.js';
import type { PatchState } from '../../shared/root-kinds.js';

const keys = {
  list: (release?: string, state?: PatchState) =>
    ['patches', 'list', release ?? null, state ?? null] as const,
  detail: (path: string) => ['patches', 'detail', path] as const,
};

/**
 * 2.1.121 (M23 `m23rel01`): the list filters by release NAME, no longer by brief.
 * 2.2.47: and by the resolved `state` (`?state=`), no longer by `applied`.
 */
export function usePatches(opts: { release?: string; state?: PatchState; enabled?: boolean } = {}) {
  return useQuery({
    enabled: opts.enabled ?? true,
    queryKey: keys.list(opts.release, opts.state),
    queryFn: () => patchesApi.list({ release: opts.release, state: opts.state }),
  });
}

export function usePatch(patchPath: string | null) {
  return useQuery({
    enabled: !!patchPath,
    queryKey: keys.detail(patchPath ?? ''),
    queryFn: () => patchesApi.get(patchPath as string),
    // 2.2.8 (M36 `m36bind01`): a missing patch (404) is a state — the chat's
    // missing-artifact banner — not a flake: no retry.
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 3,
  });
}

export function useUpdatePatchContent(patchPath: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { content: string; expectedHash: string }) =>
      patchesApi.updateContent(patchPath, input),
    // No own-write token (`lib/own-writes.ts`): the editor saves the body under
    // the frontmatter block unchanged byte for byte, and the service refuses any
    // change to the immutable keys and the state fields, so a content save
    // broadcasts no `patches:changed` (nor `file:changed`) — there is no echo to
    // absorb. A `patches:changed` arriving during the save is another writer's
    // (an agent's `mark_patch_applied` or `mark_patch_rejected`, a state change
    // in another tab) and must refetch the open detail.
    onSuccess: (written, input) => {
      // 2.1.48: the detail read is the WHOLE patch file (the route's default
      // projection), so refetching it after every debounced autosave would
      // re-download the entire patch just to learn the new hash — and a second
      // autosave fired during that long refetch would send the stale hash and
      // hit a spurious 409. The client holds the content it just sent and the
      // PUT answers hash + frontmatter: write the detail cache directly (the
      // title is re-derived, it follows the body's first heading).
      qc.setQueryData<PatchDetailResponse>(keys.detail(patchPath), (prev) =>
        prev
          ? toPatchArtifactView({
              ...prev,
              content: input.content,
              body: bodyOf(input.content),
              hash: written.hash,
              frontmatter: written.frontmatter,
            })
          : prev,
      );
      // Not a duplicate of the watcher: a body-only save broadcasts nothing, and
      // the list's "modified …" follows the file's `updatedAt`.
      qc.invalidateQueries({ queryKey: ['patches', 'list'] });
      // 2.1.102 — a body save is what adds an entry to the History tab (a
      // state change adds none), as in `useUpdateBriefContent`.
      qc.invalidateQueries({ queryKey: artifactVersionsKey('patch', patchPath) });
    },
  });
}

/**
 * 2.2.47 (M23 `bvnwdrba`, ui-view `patch-page`) — the user's door to the
 * patch's `state`: any transition, including reverting a rejection or editing
 * only the reason. The patch thread's agent moves the state only out of
 * `pending` (`mark_patch_applied` / `mark_patch_rejected`), so every revert is
 * the user's, through this hook. Sends `{ frontmatter: { state, rejected_reason? } }`.
 *
 * The server's contract on the reason: a `rejected_reason` sent with any state
 * other than `rejected` (or alone, over a file that is not rejected) is refused
 * with 400 INVALID_FIELD_VALUE, so the hook sends the reason ONLY with
 * `rejected`. `rejected` with an empty reason (after trim) is a 400 too, so the
 * caller must supply a non-empty reason — the input type requires one for
 * `rejected`, and the Settings popover disables Save until it is filled.
 * An agent write reaches open views through `patches:changed` (useFileWatcher).
 */
export type SetPatchStateInput =
  | { state: Exclude<PatchState, 'rejected'> }
  | { state: 'rejected'; rejectedReason: string };

export function useSetPatchState(patchPath: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SetPatchStateInput) =>
      patchesApi.updateFrontmatter(
        patchPath,
        input.state === 'rejected'
          ? { state: input.state, rejected_reason: input.rejectedReason }
          : { state: input.state },
      ),
    // The write's `patches:changed` echo is absorbed: the one detail refetch
    // below already follows the write (`lib/own-writes.ts`).
    onMutate: () => beginOwnWrite('patches', patchPath, { lateEcho: false }),
    onError: (_err, _input, own) => {
      if (own?.failed()) qc.invalidateQueries({ queryKey: keys.detail(patchPath) });
    },
    onSuccess: (_written, _input, own) => {
      own?.succeeded();
      qc.invalidateQueries({ queryKey: keys.detail(patchPath) });
      qc.invalidateQueries({ queryKey: ['patches', 'list'] });
    },
  });
}

export function useCreatePatchThread(patchPath: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name?: string) => patchesApi.createThread(patchPath, name),
    onSuccess: () => {
      // 2.1.48: only the threads list changed. The detail read is the WHOLE
      // patch file (the route's default projection) and the list items carry
      // no threads — refetching either re-downloaded data a new thread does not touch.
      qc.invalidateQueries({ queryKey: artifactThreadsKey('patch', patchPath) });
    },
  });
}
