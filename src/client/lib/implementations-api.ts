import { admitsBriefImplementation } from '../../shared/subjects.js';

/**
 * 2.1.103 — M65 (Brief Implementation), UI. 2.1.115: the module's own router
 * `/api/implementations`, its views (`implementations-list`,
 * `implementation-page`) and the root of the `implementations` kind — with its
 * query keys and its `file:changed` event map — are gone: the brief's
 * implementation is a workflow run of `brief-implementation`, shown by the
 * workflow run views. What stays is the gate of the `Implement` action.
 */

/**
 * Whether the project has every subject M65 requires (`kku0ujzx`): `sources`,
 * `commands` and `briefs`. An absent list is NOT taken as present: the
 * `Implement` action must not appear on a guess.
 */
export function hasBriefImplementationSubjects(capabilities: readonly string[] | null | undefined): boolean {
  return admitsBriefImplementation(capabilities ?? undefined);
}
