/**
 * The Run record's file name and the addressing of a Run shadow's record —
 * shared by `get_run` (run-read.ts), the shadow comparison
 * (release-shadow-diff.ts) and the shadow list filter (git.ts `listShadows`).
 * Pure: no git, no file system.
 *
 * 2.1.110 (M55 `0e8792bl`, M63 `wg5976ia`): the plan proposals of a Run's
 * handoff (field `planProposals`, 2.1.106) are gone from the contract, and
 * with them their reader — nothing reads that field any more.
 */

import path from 'node:path';
import { homeRunsDir } from '../workspace/home-workspace.js';
import { RUN_ID_PATTERN } from './run-id.js';

/** The record file inside the Run's record directory (`c4s-runner` dto `run-record`). */
export const RUN_RECORD_FILE = 'run.json';

/**
 * The runId of a Run shadow (M56 `1kvkuthm`): the id has the form
 * `<runId>/work` and the runId matches the runner's pattern; `null` otherwise.
 */
export function runIdOfShadow(shadowId: string): string | null {
  const match = /^([^/]+)\/work$/.exec(shadowId);
  return match && RUN_ID_PATTERN.test(match[1]!) ? match[1]! : null;
}

/** The ABSOLUTE path of the record file of `runId` under the workspace home `homeAbs`. */
export function runRecordFile(homeAbs: string, runId: string): string {
  return path.join(homeRunsDir(homeAbs), runId, RUN_RECORD_FILE);
}
