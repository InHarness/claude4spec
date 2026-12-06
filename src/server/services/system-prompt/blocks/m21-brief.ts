import type { Brief } from '../../../../shared/entities.js';
import type { Root } from '../../../../shared/types.js';
import { attrs } from '../glue.js';
import type { PromptBlock } from '../types.js';
import type { BindingSkillScopeContribution } from './m37-skills.js';

/* M21 — Briefs: the brief-tools surface, the brief's root scope and the brief
 * itself. Rendered only where a brief is pinned; which composition carries them
 * is the brief context type's own decision (see `compositions/brief.ts`). */

/**
 * M21: usage contract for the `brief-tools` MCP server.
 * Mounted only when this chat thread has `context_type='brief'`. The editorial
 * doctrine is split in two since 0.2.19: the genre's domain rules arrive in
 * `<interaction_context type="brief">` (M21), the methodology in the active
 * writing style's `workflows/brief.md`. This block is neither — it describes the
 * tool surface, so the agent knows what is callable in this thread.
 */
const BRIEF_TOOLS_USAGE = `<brief_tools_usage>
brief-tools is scoped automatically to this brief — there is no path parameter, and no way to reach another brief from this thread.
  - get_brief — the brief as { frontmatter, body, content, hash }.
  - update_brief — edits the body through EXACTLY ONE of two shapes:
      * \`textEdits\` — literal { find, replaceWith, expectedMatches? } substitutions over the whole body (omitted expectedMatches = exactly 1; overlapping matches refused). Prefer it for punctual changes.
      * \`action\` (replace | append | insert_after_section) + \`content\` — rewrites, appends, section inserts.
      * initial generation — the first write of a fresh brief (only its heading so far) is ONE update_brief({ action: 'replace', content }) carrying the whole narrative; for a closed window, the narrative you built from release_diff.
      * the answer is { newHash, replacements?, warning? } — never your content back.
      * frontmatter is IMMUTABLE for you (type, origin, generated_at).
      * expectedHash is REQUIRED: pass the hash get_brief returned (stale → BRIEF_CONFLICT, missing → VALIDATION).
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
  const baseRootId = roots.find((r) => r.builtin)?.id;
  const includesPages = baseRootId !== undefined && scopeRoots.includes(baseRootId);
  return [
    `<brief_scope ${attrs({ roots: list })}>`,
    `This brief is SCOPED to specific page roots: ${list}. It does NOT cover the whole release.`,
    `- PAGES: pass \`roots: ${arr}\` to EVERY release_diff call (the summary probe AND every heavy slice), and hand the same \`roots\` to each diff-explore subagent slice. Pages outside these roots MUST NOT enter the brief. Omitting \`roots\` defaults release_diff to ALL page roots and silently breaks this scope.`,
    `- ENTITIES are root-agnostic (release_diff never filters them by root): include entity changes that are referenced in the scoped pages' prose or are thematically tied to this scope — a relevance judgement, not a structural filter.`,
    includesPages
      ? `- This scope INCLUDES the base page root \`${baseRootId}\` (the carrier of the entity graph), so treat entities as whole-release: include ALL entity changes — omitting one would silently make the brief incomplete.`
      : `- This scope does NOT include the base page root${baseRootId ? ` \`${baseRootId}\`` : ''}, so do not sweep in unrelated entity changes; include only entities relevant to the scoped pages above.`,
    `</brief_scope>`,
  ].join('\n');
}

/**
 * 0.2.105 — address and frontmatter only. The body and its `hash` left the block
 * together: `get_brief` is the first and only reach for the content, and the
 * `expectedHash` of the first `update_brief` comes from that read.
 *
 * 2.1.102 (`ac-prompt-watku-context-type-brief-nie-z`) — the block no longer
 * carries `implemented`: the flag is the implementer's or the user's fact about
 * code the brief thread does not see, and the thread's prompt does not contain
 * its value. ASSUMPTION:dev-1022 — the criterion wins over the `szablon-current-brief`
 * template and M21 `s0i0ew6u`, which still list the flag (deviation filed).
 */
function buildCurrentBrief(brief: Brief): string {
  // 2.1.121 (M21 `evyvs198`): the window is the optional `origin`; a brief
  // without it comes from a conversation and carries no window attributes.
  const origin = brief.frontmatter.origin;
  const scopeRoots = scopeRootsOf(brief);
  return [
    `<current_brief ${attrs({
      path: brief.path,
      ...(origin
        ? {
            spec: origin.spec,
            from_release: origin.from ?? '(initial)',
            to_release: origin.to,
          }
        : {}),
      ...(scopeRoots.length > 0 ? { roots: scopeRoots.join(', ') } : {}),
    })}>`,
    `The brief's content is NOT in this prompt — read it with get_brief.`,
    `</current_brief>`,
  ].join('\n');
}

/**
 * 2.1.121 (template `szablon-binding-skill`, M37 `hobladq2`) — M21's scope
 * sentence of `<binding_skill>`, for the source `skill hosta brief-authoring`:
 * what the brief methodology of the host binds. The frame is M37's; this is the
 * only line that differs from the other sources. No row names this source yet
 * (the `brief` row is `—` in 2.1.121), so the sentence waits for its row.
 */
export const M21_BINDING_SKILL_SCOPE: BindingSkillScopeContribution = {
  module: 'M21',
  matches: (skill) => skill.source === 'host-skill' && skill.slug === 'brief-authoring',
  lines: [
    `This turn writes a brief, and the brief methodology of this application is BINDING on how you write it: how you partition the delta, how findings become a narrative, and which changes never become a unit of work. It is the same whatever writing style the specification uses.`,
  ],
};

export const M21_PROMPT_BLOCKS: readonly PromptBlock[] = [
  { name: 'brief_tools_usage', render: () => BRIEF_TOOLS_USAGE },
  { name: 'brief_scope', render: (c) => (c.brief ? buildBriefScope(c.brief, c.roots) : null) },
  { name: 'current_brief', render: (c) => (c.brief ? buildCurrentBrief(c.brief) : null) },
];
