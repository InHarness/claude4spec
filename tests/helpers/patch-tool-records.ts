/**
 * 2.1.26 — the `mcp-tool` records of the M23 patch tools, as the specification
 * states them at release 2.1.26 (2.1.121: `list_patches` filters by `release`,
 * and `implementation-tools · create_patch` joins): `transagent-tools · list_patches` (the internal
 * rendering of `list_patches`) and the two `patch-tools` tools of the patch
 * thread (`get_patch`, `mark_patch_applied`). Name, server, the description the
 * model reads, the declared parameters and the annotation hints. Copied from the
 * records, not from the code — the tests that read this file hold the registered
 * tools against it, through the shared `expectToolMatchesToolRecord` of
 * `write-tool-records.ts`, and resolve a `spec-operation` record's `narzedzia`
 * to `<server>.<tool>` through it.
 */

import type { OperationDeclaration } from '../../src/server/operations/catalog.js';
import { expectOperationMatchesRecord, type OperationRecord } from './operation-records.js';
import type { WriteToolRecord } from './write-tool-records.js';

export const PATCH_TOOL_RECORDS: Record<string, WriteToolRecord> = {
  // 2.1.121 (M23 `m23mcp01`) — the `internal` rendering of `create_patch`, on the run role's server.
  // 2.1.149 (ac `ac-opis-narzedzia-create-patch-mowi-ze-p`): unfinished or out-of-scope work is not a patch.
  "implementation-tools-create-patch": {
    server: "implementation-tools",
    name: "create_patch",
    description:
      "File a patch when the release of a declared spec project you implemented against is wrong: silent on something the code needs, assuming an API or behaviour that does not exist, contradicting the code or itself, ambiguous, or infeasible. Never file work you did not finish or that was out of your scope — that is not a patch. One patch per call; it lands in the spec project for its author to apply. Name the spec project and the release you read, describe what is wrong in one line, and put the details in the body.",
    params: [
      { name: "specProject", type: "string", required: true, description: "The `id` of a spec project declared by this codebase." },
      { name: "release", type: "string", required: true, description: "Name of the release of that spec project you read while implementing." },
      { name: "desc", type: "string", required: true, description: "One-line description of the deviation; it also shapes the file name." },
      { name: "patchKind", type: "enum(drift, missing, incorrect, clarification)", required: false, description:
          "How the release is wrong: drift (the spec says X, the code does Y and Y should stay), missing (the spec is silent on a detail you had to decide), incorrect (the spec states something untrue about existing code), clarification (the spec is ambiguous; you chose one reading)." },
      { name: "body", type: "string", required: true, description: "Markdown body of the patch: what the spec says, what the code does and why." },
    ],
    hints: { readOnlyHint: false, destructiveHint: null, idempotentHint: false, openWorldHint: null },
  },
  "transagent-tools-list-patches": {
    server: "transagent-tools",
    name: "list_patches",
    description:
      "List the patches of this specification — the set a patch series is planned from.\nOrdered by `created_at` ascending (ties by `path`; a patch without `created_at` comes last).\nFilter with `release` (a release name of this specification — only the patches filed against it)\nand `applied` (`false` = not yet applied; a patch with no `applied` field counts as false).\nEach row: { path, title, release, patchKind, applied, createdAt }; `release` is null for a patch\nwhose release is unknown. `path` is what\nrunTransagent({ contextType: 'patch', payload: { patchPath } }) takes. Paged: `limit` / `offset`,\nanswered with `total` and `hasMore`. Re-list with `applied: false` after each banka — a patch the\nbanka found already applied is flagged by it and drops out of that list.",
    params: [
      { name: "release", type: "string", required: false, description:
          "Release name of this specification. Omit for every release; a name with no release returns an empty list." },
      { name: "applied", type: "boolean", required: false, description:
          "Narrow to applied (true) or not yet applied (false). Omit for all." },
      { name: "limit", type: "integer", required: false },
      { name: "offset", type: "integer", required: false },
    ],
    hints: { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  "patch-tools-get-patch": {
    server: "patch-tools",
    name: "get_patch",
    description:
      "Read the patch this thread is anchored in — content, frontmatter and hash. This is the ONLY way to the patch's content: the system prompt carries the patch's path and frontmatter, never its body. `path` is optional here: omit it and the patch of the current thread is resolved for you; that is the normal call. For a long patch, or when a response comes back truncated, read it in windows with `range`.",
    params: [
      { name: "path", type: "string", required: false, description:
          "Patch path relative to the patches directory. Omit to address the patch of the current thread." },
      { name: "range", type: "object", required: false, description:
          "Line window `{ start, end }`, 1-based and inclusive. Use it to read a long patch in parts or to fetch the rest after a truncated response. A `start` past the end of the file is refused with the file size." },
    ],
    hints: { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  "patch-tools-mark-patch-applied": {
    server: "patch-tools",
    name: "mark_patch_applied",
    description:
      "Mark this thread's patch as applied to the specification. Call it as the LAST step, after the patch's findings are in the spec — it declares \"what this patch reported is now folded into the spec\". It is a declaration, not a computed fact: nothing verifies it against the pages or the version history. Reverting the flag is a user action in the UI; from here the value is always true.",
    params: [
      { name: "applied", type: "boolean", required: true, description:
          "Only `true` is accepted from the agent channel. Passing `false` is refused — unset the flag in the UI instead." },
      { name: "path", type: "string", required: false, description:
          "Patch path relative to the patches directory. Omit to address the patch of the current thread." },
    ],
  },
};

/**
 * A `spec-operation` record of M23 (`create-patch`, `get-patch`, `list-patches`,
 * `mark-patch-applied`) in the fields the catalog row carries; mediation
 * `direct` holds for all four.
 */
export type PatchOperationRecord = Omit<OperationRecord, 'mediacja'>;

/**
 * The registered declaration matches its record (the shared
 * `expectOperationMatchesRecord`), each named mcp-tool record resolved to
 * `<server>.<tool>` through `PATCH_TOOL_RECORDS`.
 */
export function expectPatchOperationRecord(record: PatchOperationRecord): OperationDeclaration {
  return expectOperationMatchesRecord({ ...record, mediacja: 'direct' }, PATCH_TOOL_RECORDS);
}
