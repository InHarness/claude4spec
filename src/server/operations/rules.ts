/**
 * 2.1.26 — the rules vocabulary of a catalog row: the record's `reguly`.
 *
 * M43 owns the wording of every shared rule and gives each a stable identifier
 * (M43 `ke1jxhqh`, its "Reguły wiążące operację", "Kontrakt trybu różnicowego"
 * and "Reguły paczki sekcyjnej" subsections). A row CITES a rule by that
 * identifier and never restates it (`hdqhc8xp`): an element of `rules` is an
 * identifier, optionally with the reason it is excluded — nothing else. A row
 * bound by none of the rules no field closes carries exactly one `{ id: 'n/d' }`;
 * an empty list is not a value (L3 `g8adono9`).
 *
 * The vocabulary is CLOSED (M43 `k0ddfllq`): an identifier outside it is a
 * specification error, not an extension, and adding one is a change of M43.
 */

/** Every identifier M43's domain section declares, in the order it declares them. */
export const RULE_IDS = [
  'echo-free',
  'guard-declared',
  'destructive-declared',
  'batch-required',
  'rename-heading-only',
  // 2.1.199 (M43 `j9aeyfam`, "Zlecenie z trybu planowania") — the last subsection
  // of "Reguły wiążące operację": from a turn in effective plan mode, an
  // operation founding a turn in another thread founds only a plan-mode turn
  // and refuses any other with `PLAN_MODE_DELEGATION_DENIED`.
  'plan-mode-delegation',
  // 2.2.8 (M43 `1bym2p10`, "Operacja towarzysząca") — a read or list that
  // serves a dispatching operation names it in the record's `towarzyszy`; the
  // field closes the rule, so a row never cites it.
  'companion-operation',
  'error-code-once',
  // 2.2.10 (M43 `bpejzx03`, `2pqs0xky`, `izpfwu3d`) — the reachability and
  // error-taxonomy rules the records cite (first: `get-run-input`).
  'reachable-error-code',
  'error-navigation',
  'explicit-addressing',
  'operation-only-write',
  // 2.1.166 (M43 `r7tzdg5b`, "Adresowanie projektu") — the optional `project`
  // of the project-scoped reads in the `internal` and `mcp` channels.
  'project-addressing',
  'diff-mode-declared',
  'literal-match',
  'match-count-declared',
  'edit-set-not-procedure',
  'replacements-returned',
  'diff-field-names',
  'claimed-spans-disjoint',
  'insertion-order',
  'delete-exclusive',
  'one-action-per-anchor',
] as const;

export type RuleId = (typeof RULE_IDS)[number];

/**
 * 2.2.18 (M43 `hdqhc8xp`) — identifiers are stable addresses: a withdrawn rule
 * is withdrawn UNDER its identifier, so it stays in `RULE_IDS` and is marked
 * here; the identifier never returns with another wording. M43 2.2.18
 * withdraws no rule (`plan-mode-delegation`, `j9aeyfam`, still binds), so the
 * set is empty. M43 does not forbid citing a withdrawn rule, so `rulesProblem`
 * does not consult this marker.
 */
export const WITHDRAWN_RULE_IDS: ReadonlySet<RuleId> = new Set<RuleId>([]);

/** Whether `id` is withdrawn in `withdrawn` (by default M43's own marker). */
export function isWithdrawnRule(id: RuleId, withdrawn: ReadonlySet<RuleId> = WITHDRAWN_RULE_IDS): boolean {
  return withdrawn.has(id);
}

/**
 * The rules vocabulary as M43's domain section declares it: every identifier,
 * in declaration order, each with its withdrawn mark. Withdrawing a rule marks
 * it; it never removes or renames its identifier.
 */
export function ruleVocabulary(
  withdrawn: ReadonlySet<RuleId> = WITHDRAWN_RULE_IDS,
): readonly { readonly id: RuleId; readonly withdrawn: boolean }[] {
  return RULE_IDS.map((id) => ({ id, withdrawn: withdrawn.has(id) }));
}

/**
 * The four rules a record FIELD closes (M43 `k0ddfllq`): `guard-declared` by
 * `guard`, `batch-required` by `krotnosc`, `diff-mode-declared` by `opisTresci`
 * (the row's `contentInput`) and — 2.2.8 — `companion-operation` by
 * `towarzyszy` (the row's `towarzyszy`). Citing one of them in `rules` repeats
 * what the field beside it already says, so a row never does.
 */
export const FIELD_CLOSED_RULES: ReadonlySet<RuleId> = new Set<RuleId>([
  'guard-declared',
  'batch-required',
  'diff-mode-declared',
  'companion-operation',
]);

/**
 * 2.2.8 (M43 `1bym2p10`) — the `companion-operation` rule on a row's
 * `towarzyszy`: `null` is always valid; a name must be a registered operation
 * whose `dzialanie` is `dispatch`. Returns why the value does not hold, or
 * `null` when it does. `lookup` resolves an operation name in the catalog.
 */
export function companionProblem(
  towarzyszy: string | null,
  lookup: (name: string) => { readonly dzialanie?: string } | undefined,
): string | null {
  if (towarzyszy === null) return null;
  const target = lookup(towarzyszy);
  if (!target) return `'towarzyszy' names '${towarzyszy}', which is not a registered operation`;
  if (target.dzialanie !== 'dispatch') {
    return `'towarzyszy' names '${towarzyszy}', whose dzialanie is ${target.dzialanie === undefined ? 'missing' : `'${target.dzialanie}'`}, not 'dispatch'`;
  }
  return null;
}

/** The one element of a row no remaining rule binds. */
export const NO_RULE = 'n/d' as const;

/** Upper bound of an exclusion reason (the record's `wykluczenie`, L3 `g8adono9`). */
export const EXCLUSION_MAX_LENGTH = 300;

/**
 * One element of a row's `rules`: the cited identifier, and — for an exclusion —
 * the reason it does not bind (the record's `wykluczenie`, verbatim).
 */
export interface RuleCitation {
  readonly id: RuleId | typeof NO_RULE;
  readonly exclusion?: string;
}

const RULE_ID_SET: ReadonlySet<string> = new Set(RULE_IDS);

/** One citation of an identifier outside the rules vocabulary: the citing record and the identifier. */
export interface UnknownRuleCitation {
  readonly nazwa: string;
  readonly id: string;
}

/**
 * 2.2.18 (M43 `hdqhc8xp`, `tisnrr3f`) — the search of records by `reguly[].id`:
 * every record citing an identifier that is neither in `RULE_IDS` nor `'n/d'`,
 * one entry per such citation, in record order then citation order. Identifiers
 * are stable addresses, so a citation the vocabulary does not hold is a lost
 * address; an empty list means every record cites a rule that exists.
 */
export function recordsCitingUnknownRules(
  records: readonly { readonly nazwa: string; readonly reguly: readonly { readonly id: string }[] }[],
): UnknownRuleCitation[] {
  const found: UnknownRuleCitation[] = [];
  for (const record of records) {
    for (const element of record.reguly) {
      if (element.id === NO_RULE || RULE_ID_SET.has(element.id)) continue;
      found.push({ nazwa: record.nazwa, id: element.id });
    }
  }
  return found;
}

/**
 * Why a `rules` list is not a valid citation list, or `null` when it is.
 * Mechanical, like the rest of `register()`'s checks: shape, not wording.
 */
export function rulesProblem(rules: readonly RuleCitation[]): string | null {
  if (rules.length === 0) return "'rules' is empty — cite identifiers, or one { id: 'n/d' }";
  const seen = new Set<string>();
  for (const element of rules) {
    const keys = Object.keys(element);
    const extra = keys.filter((k) => k !== 'id' && k !== 'exclusion');
    if (extra.length > 0) return `a 'rules' element carries ${extra.join(', ')} — only 'id' and 'exclusion'`;
    if (element.id === NO_RULE) {
      if (rules.length !== 1) return "'n/d' stands alone in 'rules'";
      if (element.exclusion !== undefined) return "'n/d' carries no exclusion";
      continue;
    }
    if (!RULE_ID_SET.has(element.id)) return `'${element.id}' is not an identifier of the M43 rules vocabulary`;
    if (FIELD_CLOSED_RULES.has(element.id)) return `'${element.id}' is closed by a record field and is not cited`;
    if (seen.has(element.id)) return `'${element.id}' is cited twice`;
    seen.add(element.id);
    if (element.exclusion !== undefined) {
      const reason = element.exclusion.trim();
      if (reason.length === 0) return `the exclusion of '${element.id}' has no reason`;
      if (element.exclusion.length > EXCLUSION_MAX_LENGTH) {
        return `the exclusion of '${element.id}' is longer than ${EXCLUSION_MAX_LENGTH} characters`;
      }
    }
  }
  return null;
}
