import type { CompositionEntry } from '../types.js';
import { DEFAULT_COMPOSITION } from './default.js';

/**
 * 2.1.129 — M48 × M70 `un2vdhwm`: the `workflow_editor` context type's OWN
 * composition (`promptComposition: { own: WORKFLOW_EDITOR_COMPOSITION }`).
 *
 * Stated as its differences from the default composition, so the order of the
 * bands stays the default's (the M48 recipe). Deliberately absent:
 *
 *   - `<claude4spec_identity>` — the role stands in the body of
 *     `<interaction_context type="workflow_editor">`, and the project has no
 *     pages or entities the block speaks about;
 *   - `<discovery_and_impact>` — it describes the specification graph, which
 *     this project does not have;
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`.
 *
 * Blocks absent by their own emission conditions — the writing style (and so
 * `<binding_skill>`: the row's `Wiążący skill` is `—`), the specification
 * language, the page and entity blocks, consultation — are not this list's
 * decision and keep their positions.
 */
const OMITTED: ReadonlySet<string> = new Set(['claude4spec_identity', 'discovery_and_impact', 'claude4spec_plan_mode']);

export const WORKFLOW_EDITOR_COMPOSITION: readonly CompositionEntry[] = DEFAULT_COMPOSITION.filter(
  (entry) => !OMITTED.has(entry.block),
);
