import { PLAN_EXECUTION_AGENT } from './plan-execution-agent.js';

/**
 * M55 (2.1.92, Domain "Definicje agenta Runu") — the mechanics of a Run agent
 * definition: its shape, its selection by `run_remote` and the rules of its
 * version. The definitions themselves belong to the definition modules — today
 * only M63 "Plan Execution Agent" (`plan-execution-agent.ts`); M55 keeps no
 * resource of its own that outlives a call.
 *
 * The definitions are constants of the master's package, built into the code:
 * a project, a workspace or a plugin can neither edit nor add one, so
 * `run_remote`'s `agent` takes only the names below. Each definition's
 * `content` names, one by one, every operation tagged `decyzja-czlowieka` in
 * the catalog (M43 `rp99fpc1`) at the release of its version; a change of the
 * catalog's membership raises the `version` of EVERY definition.
 *
 * The minimal c4s version is the only version bound: no upper bound (an
 * incompatibility upwards surfaces as the Run's result). Every change of
 * `content` raises `version`. The Run contract is added by the runner
 * (`c4s-runner` `modules/M07-run-execution.md` #vcj5sll6), so the content does
 * not repeat it.
 */
export interface RunAgentDefinition {
  /** Unique in the package; `run_remote`'s `agent` selects by it. */
  name: string;
  // The wire value of `c4s-runner` dto `run-request` field `agent.version` — a string.
  version: string;
  /** The prompt of the Run Agent on the executing machine. */
  content: string;
  /** The lowest c4s version (exact semver) the definition works with. */
  minC4sVersion: string;
}

/** Name of the built-in default definition (`run_remote` without `agent`). */
export const DEFAULT_RUN_AGENT_NAME = 'plan-execution';

/** The definitions by name; a duplicate name is a package error, thrown at import. */
export function runAgentDefinitionsOf(definitions: readonly RunAgentDefinition[]): Readonly<Record<string, RunAgentDefinition>> {
  const byName: Record<string, RunAgentDefinition> = {};
  for (const definition of definitions) {
    if (Object.hasOwn(byName, definition.name)) {
      throw new Error(`duplicate Run agent definition name '${definition.name}'`);
    }
    byName[definition.name] = definition;
  }
  return Object.freeze(byName);
}

/** The agent definitions of the master's package, by name. */
export const RUN_AGENT_DEFINITIONS: Readonly<Record<string, RunAgentDefinition>> = runAgentDefinitionsOf([PLAN_EXECUTION_AGENT]);

/** The definition named `name`, or `undefined`. Own keys only: `constructor`, `toString`, `__proto__` are no agent definitions. */
export function findRunAgentDefinition(
  name: string,
  definitions: Readonly<Record<string, RunAgentDefinition>> = RUN_AGENT_DEFINITIONS,
): RunAgentDefinition | undefined {
  return Object.hasOwn(definitions, name) ? definitions[name] : undefined;
}
