import { resolvePatchHeader, type PatchDetail } from '../../patch.js';
import { attrs } from '../glue.js';
import type { PromptBlock } from '../types.js';

/* M23 — Patches (body and genre attributes) with M36 — Chat Artifacts (the
 * carrier frame): the patch pinned to a patch-resolution thread. */

/**
 * M23: the patch block of a patch-resolution thread. The carrier frame (M36)
 * brings ONLY the artifact's address; the genre (M23) adds its frontmatter
 * attributes and the posture prose. 2.1.4: neither the content nor the hash —
 * those are `get_patch`'s (`patch-tools`), exactly as `<current_brief>` points
 * at `get_brief`.
 */
function buildCurrentPatch(patch: PatchDetail): string {
  // 2.2.47 (M23 `8zniateo`, brief §1.7): the header as the service resolves it
  // through the `patches` kind contract — never the legacy `status`. Resolving
  // an already-resolved header is a no-op.
  const fm = resolvePatchHeader(patch.frontmatter);
  const state = String(fm.state);
  return [
    `<current_patch ${attrs({
      path: patch.path,
      patch_kind: String(fm.patch_kind ?? ''),
      // 2.2.47: `state="pending|applied|rejected"` replaces `applied="true|false"`;
      // `rejected_reason` only when the state is `rejected`.
      state,
      rejected_reason: state === 'rejected' ? String(fm.rejected_reason ?? '') : undefined,
      // 2.1.121 (M23 `8zniateo`): the release of the pin — only when it is known.
      release: patch.release ?? undefined,
    })}>`,
    `This thread exists to resolve the patch at \`path\` — a coding agent filed it`,
    `as feedback while implementing against release \`release\` of this`,
    `specification. Its content is NOT in this prompt — read it with get_patch,`,
    `then apply its findings to the specification (edit the relevant`,
    `pages/entities).`,
    // 2.2.47 (M23 `8zniateo`, M36 `pfinrsol`, snippet `szablon-current-patch-tresc`):
    // the posture covers the patch's state.
    `\`state\` says what already happened to this patch:`,
    `  - pending — it waits; resolve it.`,
    `  - rejected — it was judged contrary to the specification, for the reason`,
    `    in \`rejected_reason\`. Do not apply it and do not call mark_patch_applied`,
    `    or mark_patch_rejected; tell the user the reason and that a rejection is`,
    `    reverted in the UI.`,
    `  - applied — it was already folded into the spec once. Do not apply it again`,
    `    unless asked to explicitly, and do not reject it.`,
    `This patch is a proposal, not a source of truth: what the specification says`,
    `now is stated only by its content, and what it said by its releases.`,
    `</current_patch>`,
  ].join('\n');
}

export const M23_PROMPT_BLOCKS: readonly PromptBlock[] = [
  {
    name: 'current_patch',
    render: (c) => (c.contextType === 'patch' && c.patch ? buildCurrentPatch(c.patch) : null),
  },
];
