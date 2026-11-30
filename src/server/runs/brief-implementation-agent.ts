import type { RunAgentCommandDefinition, RunnableProcess } from './run-agent-definitions.js';

/**
 * M65 "Brief Implementation", Runnable Process (L21) (`e4olnlp0`, 2.1.109) — the built-in Run agent
 * definition `brief-implementation`, a command (`komenda`): the Run starts the process of the same
 * name with the very command it runs with locally, with no model turn. A constant of the master's
 * package (L10 `yopfnuxs`: process lifetime, no key, created at module import, released implicitly by
 * GC), read by M55 (`run-agent-definitions.ts`, M55 `6qr50tic`).
 *
 * The module does not order work, select a definition or check its version against the environment
 * recipe (M55 does). It has no `content`: the process writes the handoff itself, according to
 * `Wynik` below, and the runner adds no Run contract.
 */

/**
 * `Minimalna wersja c4s` (M65 `kyrtqntb`): the first c4s release with the implementation loop's
 * checks (`settings.checks`) and `c4s implement --wait --handoff <file>`.
 *
 * ASSUMPTION:dev-10901 — both arrive with the release implementing specification 2.1.109, and the
 * package version follows the specification release it implements (as with
 * `PLAN_EXECUTION_MIN_C4S_VERSION`), so that release is numbered 2.1.109; no published release fixes
 * the number yet.
 */
export const BRIEF_IMPLEMENTATION_MIN_C4S_VERSION = '2.1.109';

/** `Limit czasu` (M65 `kyrtqntb`), in minutes. */
export const BRIEF_IMPLEMENTATION_TIMEOUT_MINUTES = 480;

/** `Wejście` (`b8n37nlo`), `Czekanie i odpowiedź` (`dbbkm6tj`) and `Wynik` (`y5fht61t`) of M65's L21 section. */
export const BRIEF_IMPLEMENTATION_PROCESS: RunnableProcess = Object.freeze({
  // `c4s implement <brief> --spec-project <id> --wait --handoff <plik>` — the same command as locally.
  input: Object.freeze([
    'c4s',
    'implement',
    { value: 'brief' },
    '--spec-project',
    { value: 'specProject' },
    '--wait',
    '--handoff',
    { value: 'handoff' },
  ] as const),
  // `<brief>`: the brief's path in the specification project; `<id>`: the specification project.
  taskValues: Object.freeze(['brief', 'specProject'] as const),
  handoffArgument: '--handoff',
  // `waiting` for any reason ends the command with `outcome: partial`; the resume is
  // `c4s implement --resume <id> --answer <tekst>`, and a continuation Run gives the answer by the same argument.
  resume: Object.freeze([
    'c4s',
    'implement',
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
      Object.freeze({ state: 'every unit committed', outcome: 'done' as const }),
      Object.freeze({ state: 'waiting or interrupted', outcome: 'partial' as const }),
      Object.freeze({ state: 'error, refused start or bad environment', outcome: 'failed' as const }),
    ]),
    summary: 'at waiting: the reason (gate, max-rounds, unclear-state, no-valid-result) and the question; at failed: the description',
    commits: 'the shas of the unit commits since the implementation base',
    decisions: 'the builder deviations accepted by the verifier; not the human answers of the implementation file',
    conflicts: 'empty',
  }),
});

export const BRIEF_IMPLEMENTATION_AGENT: RunAgentCommandDefinition = Object.freeze({
  name: 'brief-implementation',
  version: '1',
  inputKind: 'komenda' as const,
  minC4sVersion: BRIEF_IMPLEMENTATION_MIN_C4S_VERSION,
  timeoutMinutes: BRIEF_IMPLEMENTATION_TIMEOUT_MINUTES,
  process: BRIEF_IMPLEMENTATION_PROCESS,
});
