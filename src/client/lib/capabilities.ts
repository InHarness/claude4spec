/**
 * 2.1.77 (M21 `dcagtfpe`, M23 `iifnvhtu`, M44 `1j39ajh8`) — whether the project
 * has the capability `briefs`. `capabilities` absent (config not read yet, or
 * an older server) = present. The one place that fallback is defined: the
 * `useHasBriefs` hook (hooks/useConfig.ts)
 * goes through it.
 */
export function hasBriefsCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !capabilities || capabilities.includes('briefs');
}

/**
 * 2.1.77 (M13 `pmm7cm4c`, M20 `gv6us4lf`, M50 `0p15a2js`) — whether the
 * project has the capability `entities`. Same fallback as
 * `hasBriefsCapability`: `capabilities` absent = present.
 */
export function hasEntitiesCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !capabilities || capabilities.includes('entities');
}

/**
 * 2.1.89 (M28 q0ez9vkq) — whether the project has the capability `pages`.
 * Same fallback: `capabilities` absent = present.
 */
export function hasPagesCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !capabilities || capabilities.includes('pages');
}

/**
 * 2.1.176 (M10 `sr593wes`, M50 `0p15a2js`) — whether the project has the
 * capability `plans` (the plans list and plan page, the „Plans” item of
 * OTHERS). Same fallback: `capabilities` absent = present.
 */
export function hasPlansCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !capabilities || capabilities.includes('plans');
}

/**
 * 2.1.89 (M50 `0p15a2js`, M62) — whether the project has the capability
 * `code-root` (the `code` render branch, the code root's tree). Same fallback:
 * `capabilities` absent = present.
 */
export function hasCodeRootCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !capabilities || capabilities.includes('code-root');
}

/**
 * 2.1.129 (M70, `home-redirect-empty-state`) — whether the project has the
 * capability `workflow`. Unlike the helpers above, `capabilities` absent =
 * ABSENT: only a Workflow project has it, and an unread config must not route
 * every project away from its landing chain.
 */
export function hasWorkflowCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !!capabilities && capabilities.includes('workflow');
}
