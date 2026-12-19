import {
  BRIEFS_SUBJECT,
  ENTITIES_SUBJECT,
  PAGES_SUBJECT,
  PATCHES_SUBJECT,
  PLANS_SUBJECT,
  SOURCES_SUBJECT,
  WORKFLOW_SUBJECT,
} from '../../shared/subjects.js';

/**
 * 2.2.8 (M01 `hbib9dy0`, L24) — the client readers of a project's subjects and
 * switches. `capabilities` of the config response carries the project's
 * subjects (`pages`, `entities`, `plans`, `briefs`, `patches`, `sources`,
 * `workflow`, …) and switches (`multi-root`, `skill-exposure`); each helper
 * below names the one subject it reads. The switches are read only by the
 * settings catalog, through `requires` with `MULTI_ROOT_SWITCH` (the
 * `#directories` card, M01 `9t587fj1`) and `SKILL_EXPOSURE_SWITCH` (the skill
 * exposure elements, M52) of `shared/subjects.ts` — `assembleSettings` keeps
 * the same absent = present fallback.
 *
 * The fallback is defined here once: `capabilities` absent (config not read
 * yet, or an older server) = present — except for the subject `workflow`, and
 * except for brief implementation (`implementations-api.ts`), where absent =
 * absent.
 */

/** A subject or switch the client reads, `capabilities` absent = present. */
function presentUnlessListed(capabilities: readonly string[] | null | undefined, name: string): boolean {
  return !capabilities || capabilities.includes(name);
}

/**
 * Subject `briefs` (M21 `dcagtfpe`, M23 `iifnvhtu`, M44 `1j39ajh8`). The
 * `useHasBriefs` hook (hooks/useConfig.ts) goes through it.
 */
export function hasBriefsCapability(capabilities: readonly string[] | null | undefined): boolean {
  return presentUnlessListed(capabilities, BRIEFS_SUBJECT);
}

/** Subject `entities` (M13 `pmm7cm4c`, M20 `gv6us4lf`, M50 `0p15a2js`). */
export function hasEntitiesCapability(capabilities: readonly string[] | null | undefined): boolean {
  return presentUnlessListed(capabilities, ENTITIES_SUBJECT);
}

/** Subject `pages` (M28 `q0ez9vkq`). */
export function hasPagesCapability(capabilities: readonly string[] | null | undefined): boolean {
  return presentUnlessListed(capabilities, PAGES_SUBJECT);
}

/**
 * Subject `plans` (M10 `sr593wes`, M50 `0p15a2js`): the plans list and plan
 * page, the „Plans” item of OTHERS.
 */
export function hasPlansCapability(capabilities: readonly string[] | null | undefined): boolean {
  return presentUnlessListed(capabilities, PLANS_SUBJECT);
}

/**
 * Subject `patches` (M66 `9n0avtp1`, M23): the patch page's `Run workflow…`,
 * last-run badge and Remote Run `Cancel`, and the same badge and `Cancel` at a
 * patch row of the releases screen.
 */
export function hasPatchesCapability(capabilities: readonly string[] | null | undefined): boolean {
  return presentUnlessListed(capabilities, PATCHES_SUBJECT);
}

/**
 * Subject `sources` (M50 `0p15a2js`, M62): the `code` render branch, the code
 * root's tree.
 */
export function hasSourcesSubject(capabilities: readonly string[] | null | undefined): boolean {
  return presentUnlessListed(capabilities, SOURCES_SUBJECT);
}

/**
 * Subject `workflow` (M70, `home-redirect-empty-state`). Unlike the helpers
 * above, `capabilities` absent = ABSENT: only a Workflow project has it, and an
 * unread config must not route every project away from its landing chain.
 */
export function hasWorkflowCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !!capabilities && capabilities.includes(WORKFLOW_SUBJECT);
}
