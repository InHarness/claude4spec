/**
 * 2.1.26 — the `mcp-tool` records of the M23 patch tools, as the specification
 * states them at release 2.1.26 (2.1.121: `list_patches` filters by `release`,
 * and `implementation-tools · create_patch` joins): `transagent-tools · list_patches` (the internal
 * rendering of `list_patches`) and the `patch-tools` tools of the patch
 * thread (`get_patch`, `mark_patch_applied`, 2.2.47: `mark_patch_rejected`). Name, server, the description the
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
      { name: "specProject", type: "string", required: true, description: "id of the spec project; this code project needs patch access to it" },
      { name: "release", type: "string", required: true, description: "Name of the release of that spec project you read while implementing." },
      { name: "desc", type: "string", required: true, description: "One-line description of the deviation; it also shapes the file name." },
      { name: "patchKind", type: "enum(drift, missing, incorrect, clarification)", required: false, description:
          "How the release is wrong: drift (the spec says X, the code does Y and Y should stay), missing (the spec is silent on a detail you had to decide), incorrect (the spec states something untrue about existing code), clarification (the spec is ambiguous; you chose one reading)." },
      { name: "body", type: "string", required: true, description: "Markdown body of the patch: what the spec says, what the code does and why." },
    ],
    hints: { readOnlyHint: false, destructiveHint: null, idempotentHint: false, openWorldHint: null },
  },
  // 2.2.47 (breaking): `applied` gives way to `state`; rows carry the resolved `state`.
  "transagent-tools-list-patches": {
    server: "transagent-tools",
    name: "list_patches",
    description:
      "List the patches of this specification — the set a patch series is planned from.\nOrdered by `created_at` ascending (ties by `path`; a patch without `created_at` comes last).\nFilter with `release` (a release name of this specification — only the patches filed against it)\nand `state` (`pending` = waiting to be applied — the queue of a series; `applied`; `rejected`).\nA patch with no `state` field is read from its older `applied` field, else as pending.\nEach row: { path, title, release, patchKind, state, createdAt }; `release` is null for a patch\nwhose release is unknown. `path` is what\nrunTransagent({ contextType: 'patch', payload: { patchPath } }) takes. Paged: `limit` / `offset`,\nanswered with `total` and `hasMore`. Re-list with `state: pending` after each banka — a patch the\nbanka applied, found already applied or rejected drops out of that list. A patch a human moved\nback from rejected to pending is in the queue again, by design.",
    params: [
      { name: "release", type: "string", required: false, description:
          "Release name of this specification. Omit for every release; a name with no release returns an empty list." },
      { name: "state", type: "string", required: false, description:
          "Narrow to one state: `pending`, `applied` or `rejected`. Omit for all." },
      { name: "limit", type: "integer", required: false },
      { name: "offset", type: "integer", required: false },
    ],
    hints: { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  "patch-tools-get-patch": {
    server: "patch-tools",
    name: "get_patch",
    description:
      "Read the patch this thread is anchored in. This is the ONLY way to the patch's content: the system prompt carries the patch's path and frontmatter, never its body. There is no `path` parameter: the tool is scoped to the patch of this thread and cannot reach another one. Work in this order: call it with no parameters first — a short patch comes back whole. When the response is truncated it also carries `outline` (headings with line ranges and sizes, one entry per finding): read only the sections you need by passing their ranges in `range`, several windows in one call. Use `stat: true` for the outline alone, and `regex` (or `query`) to find where something is — every hit carries the `section` range to read next. On truncation, call again with the arguments `truncationHint` gives.",
    // 2.2.10 — the seven parameters of the artifact read contract (M36 `9ughe5kw`).
    params: [
      { name: "range", type: "object | object[]", required: false, description:
          "Scope: one window { start, end, offset? } or a list of windows, 1-based and inclusive, counted over the whole file including frontmatter. It narrows every view — content, outline and hits. Overlapping windows are merged. Take `offset` only from `truncationHint`. A start past the end of the file is refused with the file size." },
      { name: "stat", type: "boolean", required: false, description:
          "Return the outline of the scope instead of its content. Not together with `query` or `regex`." },
      { name: "query", type: "string", required: false, description:
          "Case-insensitive phrase; returns hits instead of content." },
      { name: "regex", type: "string", required: false, description:
          "Regular expression matched per line, case-insensitively; returns hits instead of content. A pattern that can only match across lines is refused." },
      { name: "limit", type: "number", required: false, description:
          "Page size of the hit list." },
      { name: "offset", type: "number", required: false, description:
          "Position in the hit list; take the next one from `truncationHint`." },
      { name: "hash", type: "string", required: false, description:
          "`hash` from an earlier response. If the patch changed since, the call is refused with CONTENT_CHANGED carrying the current hash." },
    ],
    hints: { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  "patch-tools-mark-patch-applied": {
    server: "patch-tools",
    name: "mark_patch_applied",
    description:
      "Mark this thread's patch as applied to the specification. Call it as the LAST step, after the patch's findings are in the spec — it declares \"what this patch reported is now folded into the spec\". It is a declaration, not a computed fact: nothing verifies it against the pages or the version history. There is no `path` parameter: the tool is scoped to the patch of this thread and cannot reach another one. It works only on a pending patch; a rejected patch is refused — do not apply it. For the agent, the applied state is final: changing it back is a user action in the UI.",
    params: [
      { name: "applied", type: "boolean", required: true, description:
          "Only `true` is accepted from the agent channel. Passing `false` is refused — unset the flag in the UI instead." },
    ],
  },
  // 2.2.47 (M23 `z0xgexf6`) — the patch thread's rejection.
  "patch-tools-mark-patch-rejected": {
    server: "patch-tools",
    name: "mark_patch_rejected",
    description:
      "Mark this thread's patch as rejected, with the reason. Call it as the LAST step when the patch contradicts the specification and will not be folded in — say so in your reply first. Rejection covers the whole patch: if you applied part of it and explained the rest, mark it applied instead; if the patch is merely undecided, change nothing. There is no `path` parameter: the tool is scoped to the patch of this thread and cannot reach another one. It works only on a pending patch. Calling it again on a patch already rejected writes nothing and keeps the earlier reason — the answer shows it. Reverting a rejection is a user action in the UI.",
    params: [
      { name: "reason", type: "string", required: true, description:
          "Why the patch will not be folded into the specification — one or two sentences a human can judge. Must not be empty after trimming." },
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
