import type { RunAgentCommandDefinition, RunnableProcess } from './run-agent-definitions.js';

/**
 * M63 "Plan Execution", Runnable Process (L21) (`lyabz3fo`, 2.1.114) — the built-in Run agent
 * definition `plan-execution`, a command (`komenda`): the Run starts the process of the same name —
 * the workflow `plan-execution` on the M66 engine — with the very command it runs with locally,
 * the engine's generic `c4s run-workflow plan-execution`, with no model turn. The module brings no
 * command of its own (M63 `l5broakv`; the 2.1.113 `c4s apply-plan` is gone).
 * A constant of the master's package (L10 `yopfnuxs`: process
 * lifetime, no key — it carries no project's data —, created at module import, released implicitly
 * by GC), read by M55 (`run-agent-definitions.ts`, M55 `6qr50tic`). It is the default definition of
 * `run_remote` for the input `plan` (spec-operation `run-remote`).
 *
 * Until 2.1.112 the definition was a model wrapper (`owijka`, version `10`) whose content made a
 * `c4s agent --plan` turn execute the plan and mark it applied, and bound the Run Agent's commits of
 * the plan's `applied` flag. Those obligations are gone: the wrapper over a prompt is M67
 * `prompt-execution`, and the input plan's flag is set by the workflow's closing (M63 `hx4nlv5i`),
 * not by anything this definition says. A command has no `content`.
 *
 * The module does not order work, select a definition or check its version against the environment
 * recipe (M55 does). The process writes the handoff itself, according to `Wynik` below, and the
 * runner adds no Run contract.
 */

/**
 * `Minimalna wersja c4s` (M63 `qmdm7jz1`): the lowest c4s release with the command `run-workflow`
 * and the workflow engine.
 *
 * ASSUMPTION:dev-11401 — `run-workflow` arrives with the release implementing specification 2.1.114,
 * and the package version follows the specification release it implements (as with
 * `BRIEF_IMPLEMENTATION_MIN_C4S_VERSION`), so that release is numbered 2.1.114; no published release
 * fixes the number yet.
 */
export const PLAN_EXECUTION_MIN_C4S_VERSION = '2.1.114';

/** The workflow the command starts (M63 `bvz0j1vx`), named to `c4s run-workflow`. */
export const PLAN_EXECUTION_WORKFLOW_NAME = 'plan-execution';

/** `Limit czasu` (M63 `qmdm7jz1`), in minutes. */
export const PLAN_EXECUTION_TIMEOUT_MINUTES = 240;

/** `Wejście` (`mqel74aa`), `Czekanie i odpowiedź` (`vv6ga1vy`) and `Wynik` (`orr9kbdi`) of M63's L21 section. */
export const PLAN_EXECUTION_PROCESS: RunnableProcess = Object.freeze({
  // `c4s run-workflow plan-execution <plan> --wait --handoff <plik>` — the same command as locally.
  input: Object.freeze([
    'c4s',
    'run-workflow',
    PLAN_EXECUTION_WORKFLOW_NAME,
    { value: 'plan' },
    '--wait',
    '--handoff',
    { value: 'handoff' },
  ] as const),
  // `<plan>`: the plan's path in the Run's project; the CLI runtime resolves the project.
  taskValues: Object.freeze(['plan'] as const),
  handoffArgument: '--handoff',
  // `waiting` for any reason (the engine's reasons and the own `plan-changed`) ends the command with
  // `outcome: partial`; the resume is `c4s run-workflow --resume <id> --answer <tekst> --wait
  // --handoff <plik>`, with the run's `id` from the report, and a continuation Run gives the answer by
  // the same argument.
  resume: Object.freeze([
    'c4s',
    'run-workflow',
    '--resume',
    { value: 'resumeId' },
    '--answer',
    { value: 'answer' },
    '--wait',
    '--handoff',
    { value: 'handoff' },
  ] as const),
  answerArgument: '--answer',
  result: Object.freeze({
    outcomes: Object.freeze([
      Object.freeze({ state: 'run done: true and empty conflicts', outcome: 'done' as const }),
      Object.freeze({ state: 'non-empty conflicts, waiting or interrupted', outcome: 'partial' as const }),
      Object.freeze({ state: 'refused start or error', outcome: 'failed' as const }),
    ]),
    summary: 'the course of the stages and the reviews; at waiting: the reason and the question; at failed: the description',
    commits: 'the commits of the run since its base: base, step plan, stages, fixes and closing',
    decisions: 'the executor decisions of every stage; not the human answers of the run file',
    conflicts: 'the outOfScope points of every stage; not the human answers of the run file',
  }),
});

export const PLAN_EXECUTION_AGENT: RunAgentCommandDefinition = Object.freeze({
  name: 'plan-execution',
  // 2.1.113 (M63 `qmdm7jz1`) — 10 → 11: the wrapper becomes the command `c4s apply-plan`.
  // 2.1.114 — 11 → 12: the command becomes the engine's generic `c4s run-workflow plan-execution`.
  version: '12',
  inputKind: 'komenda' as const,
  minC4sVersion: PLAN_EXECUTION_MIN_C4S_VERSION,
  timeoutMinutes: PLAN_EXECUTION_TIMEOUT_MINUTES,
  process: PLAN_EXECUTION_PROCESS,
});
