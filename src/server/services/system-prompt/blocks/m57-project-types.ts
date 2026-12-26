import { hostProjectTypeRegistry } from '../../../project-types/registry.js';
import type { PromptBlock } from '../types.js';

/*
 * M57 — Project Types (L16 `7ngvgv5z`): the BODY of `<project>`, template
 * `szablon-project-tresc-typu`. The frame and its attributes are M48's own
 * (`m48-own.ts`, template `szablon-project`); this module supplies only what
 * stands between the tags: the prompt description of the current project's type
 * entry (L20 "Opis do promptu", the `promptDescription` of the type's
 * `project-type-entry` record), inserted verbatim.
 * The text is fixed per type — no insertion from the project's data, and no
 * repetition of the slug, which the `type="…"` attribute of the same block
 * already carries.
 *
 * 2.2.26 — the separate `<project_type>` block is gone: its body moved into
 * `<project>`, which is now the one place of the prompt declaring the agent's
 * role.
 */

/**
 * The `<project>` body for a type slug, or `null` when no entry carries it.
 * Emission is always: every project has a type — explicit or the default — and
 * a project whose type the current version does not know is never activated
 * (`PROJECT_TYPE_UNKNOWN`), so no thread composes a prompt for it; the `null`
 * branch is unreachable from a live context and carries no fallback text.
 */
export function projectTypePromptBody(projectType: string): string | null {
  return hostProjectTypeRegistry().get(projectType)?.promptDescription ?? null;
}

/** M57 contributes no block of its own: its prompt contribution is the body of M48's `<project>`. */
export const M57_PROMPT_BLOCKS: readonly PromptBlock[] = [];
