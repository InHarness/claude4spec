import { PLAN_EXECUTION_AGENT } from './plan-execution-agent.js';
import { PROMPT_EXECUTION_AGENT } from './prompt-execution-agent.js';
import { BRIEF_IMPLEMENTATION_AGENT } from './brief-implementation-agent.js';

/**
 * M55 (2.1.92, Domain "Definicje agenta Runu"; 2.1.109 Runnable Process (L21) `6qr50tic`, `e1dwekyc`,
 * `nosqcr6z`, `c6n15wxj`, `0e8792bl`) — the mechanics of a Run agent definition: its shape, its
 * selection by `run_remote` and the rules of its version. The definitions themselves belong to the
 * modules of the processes they run, declared in each module's L21 section (L21 `vw55icri`): today
 * M63 "Plan Execution" (`plan-execution-agent.ts`, the command `plan-execution`, 2.1.113 — a wrapper
 * until version `10`), M67 "Prompt Run Agent" (`prompt-execution-agent.ts`, the wrapper
 * `prompt-execution`, 2.1.113) and M65 "Brief Implementation" (`brief-implementation-agent.ts`, the
 * command `brief-implementation`). M55 only
 * reads them; it keeps no resource of its own that outlives a call.
 *
 * A definition says what a Run starts: a model wrapper (`owijka`) or a c4s process command
 * (`komenda`). A wrapper carries `content`, the Run Agent's prompt, and the Run contract is added by
 * the runner (`c4s-runner` `modules/M07-run-execution.md` #vcj5sll6), so the content does not repeat
 * it. A command has no `content`: its input, its waiting with the answer and its result are the
 * fields `Wejście`, `Czekanie i odpowiedź` and `Wynik` of the process module's L21 section, and the
 * process itself writes the handoff — no model turn, no Run contract.
 *
 * The definitions are constants of the master's package, built into the code: a project, a
 * workspace or a plugin can neither edit nor add one, so `run_remote`'s `agent` takes only the
 * names below. Each wrapper's `content` names, one by one, every operation tagged
 * `decyzja-czlowieka` in the catalog (M43 `rp99fpc1`) at the release of its version; a change of the
 * catalog's membership raises the `version` of EVERY wrapper.
 *
 * The minimal c4s version is the only version bound: no upper bound (an incompatibility upwards
 * surfaces as the Run's result). Every change of `content` — of a command: of its input or of the
 * meaning of its result — raises `version`.
 */

/** `Rodzaj wejścia` of the L21 table (`vw55icri`). */
export type RunAgentInputKind = 'owijka' | 'komenda';

interface RunAgentDefinitionBase {
  /** Unique in the package; `run_remote`'s `agent` selects by it. */
  name: string;
  // The wire value of `c4s-runner` dto `run-request` field `agent.version` — a string.
  version: string;
  /** The lowest c4s version (exact semver) the definition works with. */
  minC4sVersion: string;
  /**
   * `Limit czasu` of the L21 table, in minutes (`arzrwkiq`): what the master sends in
   * `timeoutMinutes` when the order gives no timeout. Absent — an empty cell — means the host's
   * default applies and the order carries no `timeoutMinutes`.
   */
  timeoutMinutes?: number;
}

/** A model wrapper: the Run Agent runs `content` on the executing machine. */
export interface RunAgentWrapperDefinition extends RunAgentDefinitionBase {
  inputKind: 'owijka';
  /** The prompt of the Run Agent on the executing machine. */
  content: string;
}

/**
 * The value a placeholder of a process argv stands for (L21 `vw55icri`): a task value of the order
 * (`brief`, `specProject`, `plan`, `prompt`, `project`), the handoff file (`handoff`), the answer of
 * a continuation's instruction (`answer`) or the id of the process to resume (`resumeId`).
 */
export type RunnableProcessValue = 'brief' | 'specProject' | 'plan' | 'prompt' | 'project' | 'handoff' | 'answer' | 'resumeId';

/** One argv element: a literal word, or a placeholder for a value of the order. */
export type RunnableProcessArg = string | { readonly value: RunnableProcessValue };

/** The `outcome` of a Run's handoff (`c4s-runner` dto `run-handoff`). */
export type RunnableProcessOutcome = 'done' | 'partial' | 'failed';

/** The fields of the process module's L21 section, read by M55 (`6qr50tic`). */
export interface RunnableProcess {
  /**
   * `Wejście`: the argv of the command — the same command the process runs with locally. Its
   * placeholders are the task values of the order (`ffb3rhrs`) and the handoff argument, which
   * points at the handoff file.
   */
  input: readonly RunnableProcessArg[];
  /** The task values `input` takes from the order. */
  taskValues: readonly RunnableProcessValue[];
  /** The argument whose value is the handoff file. */
  handoffArgument: string;
  /**
   * `Czekanie i odpowiedź`: the argv that resumes the process with the answer of a continuation's
   * instruction, and the argument the answer travels in (`fdu51xri`).
   */
  resume: readonly RunnableProcessArg[];
  answerArgument: string;
  /** `Wynik`: the process's final states → `outcome`, and what fills the handoff's other fields. */
  result: {
    outcomes: readonly { state: string; outcome: RunnableProcessOutcome }[];
    summary: string;
    commits: string;
    decisions: string;
    conflicts: string;
  };
}

/** A process command: the Run starts the process of `process`, with no model turn. */
export interface RunAgentCommandDefinition extends RunAgentDefinitionBase {
  inputKind: 'komenda';
  /** A command has no content (`nosqcr6z`). */
  content?: undefined;
  process: RunnableProcess;
}

export type RunAgentDefinition = RunAgentWrapperDefinition | RunAgentCommandDefinition;

/** Name of the built-in default definition of the `plan` input (`run_remote` without `agent`). */
export const DEFAULT_RUN_AGENT_NAME = 'plan-execution';

/** The kinds of a Run's input (`c4s-runner` dto `run-request`, field `input.kind`). */
export type RunInputKind = 'plan' | 'prompt' | 'brief';

/**
 * 2.1.113 (M55 `c6n15wxj`): the default definition by the kind of the Run's input — `plan` →
 * `plan-execution` (M63), `prompt` → `prompt-execution` (M67), `brief` → `brief-implementation`
 * (M65). A continuation takes the default for the input kind inherited from its parent.
 */
export const DEFAULT_RUN_AGENT_BY_INPUT: Readonly<Record<RunInputKind, string>> = Object.freeze({
  plan: PLAN_EXECUTION_AGENT.name,
  prompt: PROMPT_EXECUTION_AGENT.name,
  brief: BRIEF_IMPLEMENTATION_AGENT.name,
});

/** The name of the default definition for an input of `kind`. */
export function defaultRunAgentNameFor(kind: RunInputKind): string {
  return DEFAULT_RUN_AGENT_BY_INPUT[kind];
}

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
export const RUN_AGENT_DEFINITIONS: Readonly<Record<string, RunAgentDefinition>> = runAgentDefinitionsOf([
  PLAN_EXECUTION_AGENT,
  PROMPT_EXECUTION_AGENT,
  BRIEF_IMPLEMENTATION_AGENT,
]);

/** The definition named `name`, or `undefined`. Own keys only: `constructor`, `toString`, `__proto__` are no agent definitions. */
export function findRunAgentDefinition(
  name: string,
  definitions: Readonly<Record<string, RunAgentDefinition>> = RUN_AGENT_DEFINITIONS,
): RunAgentDefinition | undefined {
  return Object.hasOwn(definitions, name) ? definitions[name] : undefined;
}

/**
 * The field `agent` of the order (`c6n15wxj`): `name`, `version` and, for a wrapper only, `content`.
 * A command's order carries no `content`.
 */
export function runRequestAgentOf(definition: RunAgentDefinition): { name: string; version: string; content?: string } {
  return definition.inputKind === 'owijka'
    ? { name: definition.name, version: definition.version, content: definition.content }
    : { name: definition.name, version: definition.version };
}

/**
 * The `timeoutMinutes` of the order (`arzrwkiq`): the given value unchanged; without one, the
 * definition's `Limit czasu`; with an empty cell `undefined` — the field does not go in the order.
 */
export function runTimeoutMinutesOf(definition: RunAgentDefinition, given: number | undefined): number | undefined {
  return given ?? definition.timeoutMinutes;
}

/**
 * An argv of a process (`Wejście` or the resume of `Czekanie i odpowiedź`) with its placeholders
 * filled. A placeholder without a value is a programming error of the caller and throws.
 */
export function processArgvOf(
  argv: readonly RunnableProcessArg[],
  values: Partial<Record<RunnableProcessValue, string>>,
): string[] {
  return argv.map((arg) => {
    if (typeof arg === 'string') return arg;
    const value = values[arg.value];
    if (value === undefined) throw new Error(`no value for the process argument '${arg.value}'`);
    return value;
  });
}
