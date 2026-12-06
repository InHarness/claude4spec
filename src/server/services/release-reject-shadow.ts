/**
 * 2.1.97 (M56 `a6jfkb91`, spec-operation `reject-shadow`) — rejecting a
 * shadow: the previewed shadow and the ancestors of its chain whose only end
 * it is vanish from the remote and locally, in one step, on a human's command
 * from the shadows screen of the workspace (2.1.121), so that they do not come
 * back with the next Fetch. 2.1.121: the shadow is addressed by the repository
 * (`repoRoot`) and its id; the reject set is read off the repository's one
 * shadow list.
 *
 * The life cycle (`m1fhnd5z`):
 *   1. validation of the request, before anything touches the repository;
 *   2. the repository lock, held to the end of the sequence (M28 `ezudoqef`) —
 *      a taken lock is a refusal (`REJECT_BUSY`), never a wait. No release
 *      mutex: no release is created;
 *   3. the guards under the lock, in the order of the taxonomy (`e1z9y2lb`):
 *      the addressing of the shadow (`GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`),
 *      a named branch (`REJECT_NO_BRANCH`), no `supersededBy`
 *      (`REJECT_SUPERSEDED`), the tip against `expectedTipSha` and the
 *      rejection set recomputed now (`r1eeccsx`) against the previewed one
 *      (`REJECT_STALE`);
 *   4. the deletion of the previewed pairs under the held lock — M28
 *      `deleteShadowRefs` (`kbmq3tvb`): the upstream's remote first, in one
 *      atomic SHA-conditioned push, then locally in one transaction;
 *   5. `git:status-changed { headChanged: false }` — emitted by the primitive.
 *
 * The primitive's result maps onto the answer: `deleted`, `local-only`,
 * `remote-only` → `200` with the same `outcome`; `stale` → `REJECT_STALE`;
 * `no-branch` → `REJECT_NO_BRANCH`; `skipped` → `GIT_UNAVAILABLE`; `error` →
 * `REJECT_FAILED` (500).
 *
 * The boundary (`wr3crd4d`): an agent turn is neither a refusal nor paused —
 * the rejection touches neither the working tree nor HEAD; the Runs registry is
 * not consulted (a continuation of a rejected parent is M55's business). No
 * release, no file, no capture (`9mtcf3y0`).
 */

import type { ShadowRejectRequest, ShadowRejectResponse } from '../../shared/entities.js';
import type { GitShadowDeleteResult } from '../../shared/git.js';
import type { GitLockHandle, GitService } from './git.js';
import { DomainError } from './tags.js';

export interface RejectShadowDeps {
  git: Pick<GitService, 'tryWithRepoLock' | 'probeRepo' | 'resolveShadow' | 'mergePrimitiveRoot' | 'deleteShadowRefs'>;
}

const FETCH_AND_REVIEW = 'run Fetch and review the shadow again';

/**
 * `VALIDATION` (400) — a missing field or one of the wrong shape, before anything touches the repository.
 * 2.1.121 (M56 `22u3o5bx`, dto `shadow-reject-request`): `repoRoot` first —
 * the repository the shadow lies in (the route resolves it before the rest).
 */
export function parseShadowRejectRequest(body: unknown): ShadowRejectRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.repoRoot !== 'string' || b.repoRoot.length === 0) {
    throw new DomainError('VALIDATION', "'repoRoot' is required: the absolute root of the repository holding the shadow, as the shadow list names it.");
  }
  for (const key of ['ref', 'expectedTipSha'] as const) {
    if (typeof b[key] !== 'string' || (b[key] as string).length === 0) {
      throw new DomainError('VALIDATION', `'${key}' is required: a non-empty string from the shadow preview.`);
    }
  }
  const set = b.expectedRejectSet;
  const pairShaped = (p: unknown): p is { id: string; tipSha: string } => {
    const pair = p as Record<string, unknown> | null;
    return (
      typeof pair === 'object' &&
      pair !== null &&
      typeof pair.id === 'string' &&
      pair.id.length > 0 &&
      typeof pair.tipSha === 'string' &&
      pair.tipSha.length > 0
    );
  };
  if (!Array.isArray(set) || !set.every(pairShaped)) {
    throw new DomainError(
      'VALIDATION',
      "'expectedRejectSet' is required: the preview's rejectSet, an array of { id, tipSha } pairs of non-empty strings.",
    );
  }
  return {
    repoRoot: b.repoRoot as string,
    ref: b.ref as string,
    expectedTipSha: b.expectedTipSha as string,
    expectedRejectSet: set.map((p) => ({ id: p.id, tipSha: p.tipSha })),
  };
}

/** `GIT_UNAVAILABLE` (400) — no repository detected (`22u3o5bx`); also raised when no git service is wired. */
export function rejectGitUnavailable(): DomainError {
  return new DomainError(
    'GIT_UNAVAILABLE',
    'A shadow is rejected on git only, and no repository was detected.',
    'Make sure the projects live in a git repository and name its root in repoRoot.',
  );
}

const noBranch = (): DomainError =>
  new DomainError('REJECT_NO_BRANCH', 'HEAD is not on a named branch — check out a branch before rejecting a shadow.');

const stale = (why: string): DomainError =>
  new DomainError('REJECT_STALE', `${why} — ${FETCH_AND_REVIEW}.`, 'Run Fetch, open the shadow again and reject it from the new preview.');

/** The pairs as a comparable value: the same ids with the same SHAs, in any order. */
function canonicalSet(pairs: ReadonlyArray<{ id: string; tipSha: string }>): string {
  return JSON.stringify(pairs.map((p) => `${p.id}\u0000${p.tipSha.trim().toLowerCase()}`).sort());
}

/** The primitive's result → the answer, or the refusal it stands for (`e1z9y2lb`). */
function toResponse(result: GitShadowDeleteResult): ShadowRejectResponse {
  switch (result.status) {
    case 'deleted':
    case 'local-only':
      return { rejected: result.ids, outcome: result.status };
    case 'remote-only':
      return { rejected: result.ids, outcome: 'remote-only', message: result.message };
    case 'stale':
      throw stale(`The shadow refs ${result.ids.join(', ')} were rewritten on the remote after the preview`);
    case 'no-branch':
      throw noBranch();
    case 'skipped':
      throw rejectGitUnavailable();
    case 'error':
      throw new DomainError(
        'REJECT_FAILED',
        `The shadow was not rejected — local shadows were not changed: ${result.message}`,
      );
  }
}

/**
 * Reject the shadow named by `body.ref` with the previewed rejection set.
 * Resolves to the `200` answer; throws the refusals and failures of the
 * taxonomy as `DomainError`s.
 */
export async function rejectShadow(deps: RejectShadowDeps, body: unknown): Promise<ShadowRejectResponse> {
  // 1. Validation — before the lock and the repository.
  const request = parseShadowRejectRequest(body);
  // 2. The repository lock — refuses, never waits. An agent turn is no refusal.
  const run = await deps.git.tryWithRepoLock((lock) => sequence(deps, request, lock));
  if (run === null) {
    throw new DomainError(
      'REJECT_BUSY',
      'A git operation is running — try rejecting the shadow again in a moment.',
    );
  }
  return run;
}

async function sequence(
  deps: RejectShadowDeps,
  request: ShadowRejectRequest,
  lock: GitLockHandle,
): Promise<ShadowRejectResponse> {
  const { git } = deps;
  // 3. The guards under the lock, in the taxonomy's order.
  const repo = await git.probeRepo();
  if (!repo?.rootPath) throw rejectGitUnavailable();
  // The rejection set is recomputed here, under the lock, off the same
  // supersession of the repository's one shadow list the preview used
  // (`r1eeccsx`, 2.1.121: the list is per repository, not per project).
  const shadow = await git.resolveShadow(request.ref, repo, { supersession: true, rejectSet: true });
  if (!shadow) {
    throw new DomainError(
      'SHADOW_NOT_FOUND',
      `No shadow '${request.ref}' to reject: the ref does not exist under refs/runs/, has no common ancestor with HEAD, or is already contained in HEAD (accepted).`,
      'List the shadows with GET /api/git/shadows.',
    );
  }
  const gate = await git.mergePrimitiveRoot();
  if ('refusal' in gate) {
    if (gate.refusal.status === 'no-branch') throw noBranch();
    throw rejectGitUnavailable();
  }
  if (shadow.supersededBy && shadow.supersededBy.length > 0) {
    const err = new DomainError(
      'REJECT_SUPERSEDED',
      `The shadow '${shadow.id}' is superseded by ${shadow.supersededBy.join(', ')} — reject the end of the chain.`,
    );
    Object.assign(err, { details: shadow.supersededBy });
    throw err;
  }
  if (shadow.tipSha !== request.expectedTipSha.trim().toLowerCase()) {
    throw stale(`The shadow '${shadow.id}' moved since the preview was computed`);
  }
  const current = shadow.rejectSet ?? [{ id: shadow.id, tipSha: shadow.tipSha }];
  if (canonicalSet(current) !== canonicalSet(request.expectedRejectSet)) {
    throw stale(`The rejection set of the shadow '${shadow.id}' changed since the preview was computed`);
  }

  // 4. Only the previewed pairs are deleted — under the held lock.
  const result = await git.deleteShadowRefs(request.expectedRejectSet, { root: gate.root, lock });
  return toResponse(result);
}
