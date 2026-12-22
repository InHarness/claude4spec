import type { CompositionEntry } from '../types.js';
import { DEFAULT_COMPOSITION } from './default.js';

/**
 * 2.1.129 — M48 × M70 `un2vdhwm`: the `workflow_editor` context type's OWN
 * composition (`promptComposition: { own: WORKFLOW_EDITOR_COMPOSITION }`).
 *
 * Stated as its differences from the default composition, so the order of the
 * bands stays the default's (the M48 recipe): the prompt opens with `<project>`
 * and the type's role description — the mode narrows the turn and declares no
 * role — then the mode. Deliberately absent:
 *
 *   - `<discovery_and_impact>` — it describes the specification graph, which
 *     this project does not have;
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`.
 *
 * Blocks absent by their own emission conditions — the project roots, the writing style (and so
 * `<binding_skill>`: the row's `Wiążący skill` is `—`), the specification
 * language, the page and entity blocks, consultation — are not this list's
 * decision and keep their positions.
 */
const OMITTED: ReadonlySet<string> = new Set(['discovery_and_impact', 'claude4spec_plan_mode']);

export const WORKFLOW_EDITOR_COMPOSITION: readonly CompositionEntry[] = DEFAULT_COMPOSITION.filter(
  (entry) => !OMITTED.has(entry.block),
);
