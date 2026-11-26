/**
 * 2.1.106 (M55 `0e8792bl`, M56 `zp99d7b2`, M28 `dadc3w49`) — the plan proposals
 * of a Run's handoff (`c4s-runner` dto `run-handoff`, field `planProposals`) and
 * the Run record they are read from. Shared by `get_run` (run-read.ts), the
 * shadow comparison (release-shadow-diff.ts) and the shadow list filter
 * (git.ts `listShadows`), so all three read the same items the same way.
 * Pure: no git, no file system.
 */

import path from 'node:path';
import { homeRunsDir } from '../workspace/home-workspace.js';
import { RUN_ID_PATTERN } from './run-id.js';

/** The record file inside the Run's record directory (`c4s-runner` dto `run-record`). */
export const RUN_RECORD_FILE = 'run.json';

/**
 * One plan proposal of a Run's handoff: a plan the Run wanted to create or
 * change and did not write. The master does not carry it out.
 */
export interface RunPlanProposal {
  projectId: string;
  kind: 'create' | 'update';
  /** Present with `update` only. */
  path?: string;
  title: string;
  content: string;
  reason: string;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * The handoff's `planProposals`, item by item in the DTO's shape. An absent or
 * empty list means no proposal (the DTO: an empty list means the same as no
 * field) → `undefined`; an item not of the shape is dropped rather than
 * reported half-read.
 */
export function pickPlanProposals(v: unknown): RunPlanProposal[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: RunPlanProposal[] = [];
  for (const item of v) {
    if (!isObject(item)) continue;
    const { projectId, kind, path: planPath, title, content, reason } = item;
    if (typeof projectId !== 'string' || typeof title !== 'string' || typeof content !== 'string' || typeof reason !== 'string') continue;
    if (kind !== 'create' && kind !== 'update') continue;
    const proposal: RunPlanProposal = { projectId, kind, title, content, reason };
    if (kind === 'update') {
      if (typeof planPath !== 'string') continue;
      proposal.path = planPath;
    }
    out.push(proposal);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * The plan proposals of the handoff of the Run record `text` (raw `run.json`).
 * `undefined` — never an error — for a missing (`null`) or unreadable record,
 * a record without a handoff, or a handoff without a non-empty list.
 */
export function recordPlanProposals(text: string | null): RunPlanProposal[] | undefined {
  if (text === null) return undefined;
  try {
    const record = JSON.parse(text) as unknown;
    if (!isObject(record) || !isObject(record.handoff)) return undefined;
    return pickPlanProposals(record.handoff.planProposals);
  } catch {
    return undefined;
  }
}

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
