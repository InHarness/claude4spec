import { ApiError } from './api-core.js';

/**
 * 2.1.111 (M17 `s7554pgt`): the refusal `RELEASE_CONTENT_UNAVAILABLE` (409) of
 * `GET /api/releases/:from/diff/:to` and `GET /api/releases/:name/snapshot` — a
 * release whose content git cannot give, because its commit-marker (or the
 * marker of the successor the reign model needs) is in the history of no ref
 * outside the shadow namespace. A state of the data, not a transient failure:
 * it is not retried, and the release card shows it as «a release without a diff».
 */
export const RELEASE_CONTENT_UNAVAILABLE = 'RELEASE_CONTENT_UNAVAILABLE';

export function isReleaseContentUnavailable(err: unknown): boolean {
  return err instanceof ApiError && err.code === RELEASE_CONTENT_UNAVAILABLE;
}
