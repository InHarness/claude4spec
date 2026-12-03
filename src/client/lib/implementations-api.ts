import { CODE_WRITE_CAPABILITY_NAME } from '../../shared/root-kinds.js';

/**
 * 2.1.103 — M65 (Brief Implementation), UI. 2.1.115: the module's own router
 * `/api/implementations`, its views (`implementations-list`,
 * `implementation-page`) and the root of the `implementations` kind — with its
 * query keys and its `file:changed` event map — are gone: the brief's
 * implementation is a workflow run of `brief-implementation`, shown by the
 * workflow run views. What stays is the gate of the `Implement` action.
 */

/**
 * Whether the project has M65's capability `code-write`. Unlike the older
 * capabilities, an absent list is NOT taken as present: without `code-write`
 * the `Implement` action must not appear on a guess.
 */
export function hasCodeWriteCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !!capabilities && capabilities.includes(CODE_WRITE_CAPABILITY_NAME);
}
