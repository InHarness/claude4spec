/**
 * 2.1.26 — the `mcp-tool` records of the M21 brief tools, as the specification
 * states them: the `brief-tools` tools of the thread mount (`internal`) —
 * 2.1.151: five, `list_briefs` moved here from `transagent-tools`. Name, server, the description the model
 * reads, the declared parameters and the annotation hints. Copied from the
 * records, not from the code — the tests that read this file hold the
 * registered tools against it, through the shared `expectToolMatchesToolRecord`
 * of `write-tool-records.ts`.
 *
 * 2.1.121 (M12 `ecawzsbr`) — the four `-explicit` twins of the threadless mount
 * (external `mcp`, `path` required) are gone with the `brief` profile of the
 * external channel.
 */

import type { WriteToolRecord } from './write-tool-records.js';

export const BRIEF_TOOL_RECORDS: Record<string, WriteToolRecord> = {
  "brief-tools-get-brief": {
    server: "brief-tools",
    name: "get_brief",
    description:
      "Read the brief this thread is anchored in. This is the ONLY way to the brief's content: the system prompt carries the brief's path and frontmatter, never its body and never its hash. There is no `path` parameter: the tool is scoped to the brief of this thread and cannot reach another one. Work in this order: call it with no parameters first — a short brief comes back whole. When the response is truncated it also carries `outline` (headings with line ranges and sizes): read only the sections you need by passing their ranges in `range`, several windows in one call. Use `stat: true` for the outline alone, and `regex` (or `query`) to find where something is — every hit carries the `section` range to read next. On truncation, call again with the arguments `truncationHint` gives. The returned `hash` arms `expectedHash` on the next `update_brief`; pass it as `hash` while reading in parts, and on CONTENT_CHANGED start again with `stat`. Call it before editing, and again after a system reminder says the file changed underneath you.",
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
          "`hash` from an earlier response. If the brief changed since, the call is refused with CONTENT_CHANGED carrying the current hash." },
    ],
    hints: { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  "brief-tools-update-brief": {
    server: "brief-tools",
    name: "update_brief",
    description:
      "Edit the brief of this thread — no `path` parameter, no way to reach another brief.\n\nFOUNDING: in a thread with no brief yet, the first call founds one. It REQUIRES `title` (the brief's heading) and `action` + `content`; pass `origin` to found a brief from a release window, omit it for a brief without one. A window that does not validate (undeclared or not-ready spec, unknown release, reversed or equal ends) is refused and nothing is created — do NOT retry without `origin`. The brief is attached to THIS thread. No `title` → MISSING_TITLE, nothing created. No `expectedHash` needed for it. Once the thread has a brief, `title` and `origin` are refused.\n\nTWO INPUT SHAPES, EXACTLY ONE PER CALL:\n- `action` + `content`: `replace` swaps the brief body, `append` adds at the end, `insert_after_section` places content after a section addressed by `anchor` or `heading`.\n- `textEdits`: literal substitutions over the whole brief, without resending untouched text. Use it for a few sentences; use `action` + `content` to write or rewrite.\n\n`find` matches BYTE FOR BYTE. `expectedMatches` OMITTED MEANS EXACTLY ONE; pass a number or `\"all\"`. Patterns are counted on the brief BEFORE the write.\n\n`expectedHash` is MANDATORY on every edit of an existing brief: pass the hash from `get_brief`. The brief is edited in parallel by this thread, a human in the UI and an implementer in the terminal.\n\nAn `anchor` that no longer resolves appends at the end with a warning. A heading inside a code block is never a target; a `heading` matching several lands after the first, with a warning.\n\nFrontmatter is not editable here; only `implemented` is mutable, through its own route.",
    params: [
      { name: "title", type: "string", required: false, description:
          "FOUNDING ONLY: the heading of the brief this call founds, in a thread that has no brief yet. Required then; refused once the thread has a brief." },
      // 2.2.36 — the founding call's release window.
      { name: "origin", type: "object", required: false, description:
          "FOUNDING ONLY: `{ spec, from, to, roots? }` — the release window of a declared specification this brief is generated from; `to` required, `from: null` = from the beginning. Refused once the thread has a brief." },
      { name: "action", type: "enum(replace, append, insert_after_section)", required: false, description:
          "ACTION SHAPE: what to do with `content` — swap the addressed range, add at the end, or insert after an addressed section. Required together with `content`; forbidden with `textEdits`." },
      { name: "content", type: "string", required: false, description:
          "ACTION SHAPE: full text this edit contributes — write the range out. Required together with `action`; forbidden with `textEdits`." },
      { name: "textEdits", type: "object[]", required: false, description:
          "DIFFERENTIAL SHAPE: `[{ find, replaceWith, expectedMatches? }]` applied to the whole brief. `find` is literal, byte for byte; `expectedMatches` omitted means exactly one hit, a number means exactly that many, `\"all\"` means every occurrence. Mutually exclusive with `action` and `content`." },
      { name: "anchor", type: "string", required: false, description:
          "Section anchor to address for `insert_after_section`. Unknown anchor degrades to append-at-end with a warning." },
      { name: "heading", type: "string", required: false, description:
          "Heading text to address for `insert_after_section`, as an alternative to `anchor`." },
      { name: "expectedHash", type: "string", required: false, description:
          "sha256 of the brief as you last read it. Required on every edit of an existing brief; not needed for the founding call. Missing → VALIDATION; mismatch → BRIEF_CONFLICT carrying the current hash." },
      { name: "changeSummary", type: "string", required: false, description:
          "One-line description of what this edit changes, recorded with the version." },
    ],
    hints: { readOnlyHint: false, destructiveHint: null, idempotentHint: false, openWorldHint: null },
  },
  "brief-tools-list-brief-versions": {
    server: "brief-tools",
    name: "list_brief_versions",
    description:
      "List the version history of the brief — metadata only, never content. Use it to see what changed and when before pulling a specific snapshot with `get_brief_version`. There is no `path` parameter: the tool addresses the brief of this thread only.",
    params: [
      { name: "limit", type: "integer", required: false },
      { name: "offset", type: "integer", required: false },
    ],
    hints: { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  "brief-tools-get-brief-version": {
    server: "brief-tools",
    name: "get_brief_version",
    description:
      "Read one historical snapshot of the brief, addressed by version number from `list_brief_versions`. Use it to see what the brief said before an edit — it does not restore anything and does not touch the live file. There is no `path` parameter: the tool addresses the brief of this thread only.",
    params: [
      { name: "version", type: "integer", required: true, description:
          "Version number, from list_brief_versions." },
    ],
    hints: { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  "brief-tools-list-briefs": {
    server: "brief-tools",
    name: "list_briefs",
    description:
      "List the briefs of this codebase project — use it to turn a brief's name into its `path`\nand to orient yourself in the set. It does not attach a brief to this thread: the brief of this\nthread is the one it was opened on, or the one your first `update_brief` with a `title` founds.\nOrdered by `generatedAt`, newest first; equal timestamps by `path`, compared numerically by segment.\nFilter with `implemented` (`false` = not yet implemented).\nEach row: { path, title, origin?, implemented, generatedAt } — no brief content. `origin` is\n{ spec, from, to, roots? } for a brief generated from a release window; a brief written from a\nconversation has none.\nPaged: `limit` / `offset`, answered with `total` (counted after the filter) and `hasMore`.",
    params: [
      { name: "implemented", type: "boolean", required: false, description:
          "Narrow to implemented (true) or pending (false). Omit for all." },
      { name: "limit", type: "integer", required: false },
      { name: "offset", type: "integer", required: false },
    ],
    hints: { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  // 2.1.121 (M21 `mb8v7ra9`) — the internal rendering of `mark_brief_implemented`,
  // on the run role's server.
  "implementation-tools-mark-brief-implemented": {
    server: "implementation-tools",
    name: "mark_brief_implemented",
    description:
      "Mark the brief of this codebase as implemented; the flag lands in the run commit that closes your turn. Call it only after you have checked that every change the brief asks for is in place, or that the remainder went to a follow-up brief — a brief whose remainder went to a follow-up brief may be marked, and your step report names that follow-up brief.",
    params: [
      { name: "path", type: "string", required: true, description:
          "Path of the brief within this codebase's briefs root, as the run was started with." },
    ],
    hints: { readOnlyHint: null, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
};
