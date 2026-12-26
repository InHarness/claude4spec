import type { Brief } from '../../../../shared/entities.js';
import type { Root } from '../../../../shared/types.js';
import { attrs, hasServer } from '../glue.js';
import type { PromptBlock } from '../types.js';

/* M21 — Briefs: the brief-tools surface, the brief's root scope and the brief
 * itself. 2.1.151 (M21 `syy0wxra`): conditional positions of the `codebase_chat`
 * composition (`compositions/codebase-chat.ts`, M48 `dkw9n1cn`) — the contract
 * stands when `brief-tools` is registered, the scope and the current brief only in
 * a thread with a pinned brief. */

/**
 * M21: usage contract for the `brief-tools` MCP server.
 * 2.1.151 (M21 `i0w83n73`): mounted on every `codebase_chat` thread, with a
 * pinned brief or without one (M74 `t6h0l0p3`), so the block stands whenever
 * the server is registered — it also says how a thread without a brief founds one. The editorial doctrine is split in two:
 * the mode's rules arrive in `<interaction_context type="codebase_chat">` (M74), the methodology (2.1.121) in the
 * host skill `brief-authoring`, listed in `<available_skills>` (2.1.151). This block is
 * neither — it describes the tool surface, so the agent knows what is callable
 * in this thread. Template `szablon-brief-tools-usage`.
 */
const BRIEF_TOOLS_USAGE = `<brief_tools_usage>
brief-tools is scoped automatically to the brief of THIS thread — there is no path parameter, and no way to edit another brief from this thread.
  - Thread with no brief yet: your first update_brief FOUNDS one. Pass \`title\` (the brief's heading) with \`action\` + \`content\`, and \`origin\` when the brief is generated from a release window (omit it otherwise); the brief is attached to this thread, and the answer carries its \`briefPath\`. Without \`title\` → MISSING_TITLE, nothing is created. A refused window creates nothing: report the refusal, do not found the brief without \`origin\`. get_brief in such a thread → BRIEF_NOT_FOUND.
  - list_briefs — the briefs of this project, { path, title, origin?, implemented, generatedAt }, no content. Use it to turn a brief's name into its path; it does not attach a brief to this thread.
  - get_brief — the brief as { frontmatter, body, content, hash }.
  - update_brief — edits the body through EXACTLY ONE of two shapes:
      * \`textEdits\` — literal { find, replaceWith, expectedMatches? } substitutions over the whole body (omitted expectedMatches = exactly 1; overlapping matches refused). Prefer it for punctual changes.
      * \`action\` (replace | append | insert_after_section) + \`content\` — rewrites, appends, section inserts.
      * initial generation — the first write of a fresh brief (only its heading so far) is ONE update_brief({ action: 'replace', content }) carrying the whole narrative; for a brief with \`origin\`, the narrative you built from the delta of its window and from the code.
      * the answer is { newHash, replacements?, warning? } — never your content back.
      * frontmatter is IMMUTABLE for you (type, origin, generated_at), and you never set \`implemented\` — that is a declaration made by whoever implemented the brief.
      * expectedHash is REQUIRED on every edit of an existing brief: pass the hash get_brief returned (stale → BRIEF_CONFLICT, missing → VALIDATION). Once the thread has a brief, \`title\` and \`origin\` are refused.
      * insert_after_section never refuses a missing target. One it cannot find — an anchor that is not in the brief, a heading that matches nothing or only a line inside a code block — appends the fragment at the END of the brief, and the answer carries a \`warning\`. A heading matching several headings lands after the FIRST of them, also with a \`warning\`. Read the \`warning\` whenever it is there; address sections by anchor when the brief has one.
  - list_brief_versions / get_brief_version — the brief's version history and one snapshot with content.
</brief_tools_usage>`;

/** 2.1.121 (M21 `4xwwuy3k`): the scope is `origin.roots`; absent or `[]` = every page root. */
function scopeRootsOf(brief: Brief): string[] {
  const roots = brief.frontmatter.origin?.roots;
  return Array.isArray(roots) ? roots.filter((r) => typeof r === 'string') : [];
}

function buildBriefScope(brief: Brief, roots: readonly Root[]): string | null {
  const scopeRoots = scopeRootsOf(brief);
  // 0.1.96 (L13, M21 §121-123): when the brief is scoped to specific page roots,
  // make that scope an explicit, actionable directive — the raw `roots:` frontmatter
  // line inside <current_brief> is too easy for the author to miss, so scoping must
  // not depend on it. Whole-release briefs (no `roots`) emit nothing here.
  if (scopeRoots.length === 0) return null;
  const list = scopeRoots.join(', ');
  const arr = JSON.stringify(scopeRoots);
  // 0.2.101: "does the scope contain the BASE root" is a question about the
  // `builtin` flag, not about the literal `pages` — a project whose base root
  // was renamed to `docs` must still get the whole-release entity directive.
  // 2.1.121: the brief thread runs in a Codebase project, whose own roots carry
  // no base page root; `origin.roots` names roots of the ORIGIN specification,
  // so without a base root here its default identifier `pages` stands in.
  const baseRootId = roots.find((r) => r.builtin)?.id ?? 'pages';
  const includesPages = scopeRoots.includes(baseRootId);
  return [
    `<brief_scope ${attrs({ roots: list })}>`,
    `This brief is SCOPED to specific page roots of the origin specification: ${list}. It does NOT cover the whole release window.`,
    `- PAGES: pass \`roots: ${arr}\` to EVERY spec_project_release_diff call (the summary probe AND every heavy slice), and hand the same \`roots\` to each diff-explore subagent slice. Pages outside these roots MUST NOT enter the brief. Omitting \`roots\` defaults the delta to ALL page roots and silently breaks this scope.`,
    `- ENTITIES are root-agnostic (the delta never filters them by root): include entity changes that are referenced in the scoped pages' prose or are thematically tied to this scope — a relevance judgement, not a structural filter.`,
    includesPages
      ? `- This scope INCLUDES the base page root \`${baseRootId}\` (the carrier of the entity graph), so treat entities as whole-window: include ALL entity changes — omitting one would silently make the brief incomplete.`
      : `- This scope does NOT include the base page root \`${baseRootId}\`, so do not sweep in unrelated entity changes; include only entities relevant to the scoped pages above.`,
    `</brief_scope>`,
  ].join('\n');
}

/**
 * 0.2.105 — address and frontmatter only. The body and its `hash` left the block
 * together: `get_brief` is the first and only reach for the content, and the
 * `expectedHash` of the first `update_brief` comes from that read.
 *
 * 2.1.121 (template `szablon-current-brief`, M21 `s0i0ew6u`) — the block
 * carries the brief's address and its origin: `origin_spec` / `origin_from` /
 * `origin_to` (and `roots` when scoped) for a brief with `origin`, the marker
 * `origin="conversation"` for a brief from a conversation. It does not carry
 * `implemented`, nor any distinction of an open window: every window is closed.
 */
function buildCurrentBrief(brief: Brief): string {
  // 2.1.121 (M21 `evyvs198`): the window is the optional `origin`; a brief
  // without it comes from a conversation and says so.
  const origin = brief.frontmatter.origin;
  const scopeRoots = scopeRootsOf(brief);
  return [
    `<current_brief ${attrs({
      path: brief.path,
      ...(origin
        ? {
            origin_spec: origin.spec,
            origin_from: origin.from ?? '(initial)',
            origin_to: origin.to,
            ...(scopeRoots.length > 0 ? { roots: scopeRoots.join(', ') } : {}),
          }
        : { origin: 'conversation' }),
    })}>`,
    `The brief's content is NOT in this prompt — read it with get_brief.`,
    // 2.1.193 (M21 `s0i0ew6u`, M36 `pfinrsol`): a fixed sentence on the brief's status.
    `This brief is your work order, not a source of truth: what the specification says is stated only by its released content.`,
    `</current_brief>`,
  ].join('\n');
}

export const M21_PROMPT_BLOCKS: readonly PromptBlock[] = [
  // Conditional (M21 `syy0wxra`, `i0w83n73`, M48 `dkw9n1cn` pos. 6): the contract
  // stands whenever `brief-tools` is registered, a brief pinned or not.
  { name: 'brief_tools_usage', render: (c) => (hasServer(c.mcpInventory, 'brief-tools') ? BRIEF_TOOLS_USAGE : null) },
  { name: 'brief_scope', render: (c) => (c.brief ? buildBriefScope(c.brief, c.roots) : null) },
  { name: 'current_brief', render: (c) => (c.brief ? buildCurrentBrief(c.brief) : null) },
];
