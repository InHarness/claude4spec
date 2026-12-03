import type { RunAgentCommandDefinition, RunnableProcess } from './run-agent-definitions.js';

/**
 * M65 "Brief Implementation", Runnable Process (L21) (`e4olnlp0`, 2.1.115) — the built-in Run agent
 * definition `brief-implementation`, a command (`komenda`): the Run starts the process of the same
 * name — the workflow `brief-implementation` on the M66 engine — with the very command it runs with
 * locally, the engine's generic `c4s run-workflow brief-implementation`, with no model turn. The
 * module brings no command of its own (M65 `w10lobd7`; the 2.1.109 `c4s implement` is no longer what
 * a Run calls). A constant of the master's package (L10 `iyzsanl9`: process lifetime, no key — it
 * carries no project's data —, created at module import, released implicitly by GC), read by M55
 * (`run-agent-definitions.ts`, M55 `6qr50tic`). It is the default definition of `run_remote` for the
 * input `brief` (M55 `c6n15wxj`).
 *
 * The module does not order work, select a definition or check its version against the environment
 * recipe (M55 does). It has no `content`: the process writes the handoff itself — the engine's run
 * report, composed from the run file, according to `Wynik` below — and the runner adds no Run
 * contract.
 */

/**
 * `Minimalna wersja c4s` (M65 `kyrtqntb`): the lowest c4s release in which `c4s run-workflow` runs
 * the workflow `brief-implementation` — the first release with the declaration `brief-implementation`
 * in the workflow engine.
 *
 * ASSUMPTION:dev-11501 — the declaration arrives with the release implementing specification
 * 2.1.115, and the package version follows the specification release it implements (as with
 * `PLAN_EXECUTION_MIN_C4S_VERSION`), so that release is numbered 2.1.115; no published release fixes
 * the number yet.
 */
export const BRIEF_IMPLEMENTATION_MIN_C4S_VERSION = '2.1.115';

/**
 * The workflow the command starts (M65 `zz8f1kjj`), named to `c4s run-workflow`. The same value as
 * the engine registry's `BRIEF_IMPLEMENTATION_WORKFLOW_NAME` (`implementations/workflow.ts`); kept
 * here so the package constant does not import the workflow declaration.
 */
export const BRIEF_IMPLEMENTATION_RUN_WORKFLOW_NAME = 'brief-implementation';

/** `Limit czasu` (M65 `kyrtqntb`), in minutes. */
export const BRIEF_IMPLEMENTATION_TIMEOUT_MINUTES = 480;

/** `Wejście` (`b8n37nlo`), `Czekanie i odpowiedź` (`dbbkm6tj`) and `Wynik` (`y5fht61t`) of M65's L21 section. */
export const BRIEF_IMPLEMENTATION_PROCESS: RunnableProcess = Object.freeze({
  // `c4s run-workflow brief-implementation <brief> --input-project <id> --wait --handoff <plik>` —
  // the same command as locally.
  input: Object.freeze([
    'c4s',
    'run-workflow',
    BRIEF_IMPLEMENTATION_RUN_WORKFLOW_NAME,
    { value: 'brief' },
    '--input-project',
    { value: 'specProject' },
    '--wait',
    '--handoff',
    { value: 'handoff' },
  ] as const),
  // `<brief>`: the brief's path in the specification project; `<id>`: the specification project.
  taskValues: Object.freeze(['brief', 'specProject'] as const),
  handoffArgument: '--handoff',
  // `waiting` for any reason (`gate`, `max-rounds`, `unclear-state`, `no-valid-result`,
  // `role-question`) ends the command with `outcome: partial`, the reason and the question in
  // `summary`; the resume is `c4s run-workflow --resume <id> --answer <tekst> --wait --handoff
  // <plik>`, with the run's `id` from the report, and a continuation Run gives the answer by the same
  // argument — also the answer to a role's question.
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
  // The engine's run report, composed from the run file.
  result: Object.freeze({
    outcomes: Object.freeze([
      Object.freeze({ state: 'run done', outcome: 'done' as const }),
      Object.freeze({ state: 'waiting or interrupted', outcome: 'partial' as const }),
      Object.freeze({ state: 'error, refused start or bad environment', outcome: 'failed' as const }),
    ]),
    summary:
      'the course of the waves and units; at waiting: the reason (gate, max-rounds, unclear-state, no-valid-result, role-question) and the question; at failed: the description',
    commits: 'the commits of the run since its base, with the trailer C4s-Workflow-Run',
    decisions: 'the builder deviations accepted by the verifier; not the human answers of the run file',
    conflicts: 'empty; not the human answers of the run file',
  }),
});

export const BRIEF_IMPLEMENTATION_AGENT: RunAgentCommandDefinition = Object.freeze({
  name: 'brief-implementation',
  // 2.1.115 (M65 `kyrtqntb`) — 1 → 2: the command becomes the engine's generic
  // `c4s run-workflow brief-implementation`, and the result the engine's run report.
  version: '2',
  inputKind: 'komenda' as const,
  minC4sVersion: BRIEF_IMPLEMENTATION_MIN_C4S_VERSION,
  timeoutMinutes: BRIEF_IMPLEMENTATION_TIMEOUT_MINUTES,
  process: BRIEF_IMPLEMENTATION_PROCESS,
});
