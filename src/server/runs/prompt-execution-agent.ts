import type { RunAgentWrapperDefinition } from './run-agent-definitions.js';

/**
 * M67 "Prompt Run Agent" (2.1.113) — the built-in definition of the remote-work agent
 * "prompt-execution": its content, its current version and the lowest c4s release it works with.
 * A constant of the master's package (L10 `2fu7vs5e`: process lifetime, no key — it carries no
 * project's data —, created at module import, released implicitly by GC).
 *
 * M67 Runnable Process (L21) "Definicja agenta Runu" (`hpujed9x`): `prompt-execution` is a definition
 * of kind `owijka` (a model wrapper), version `1`, with an empty `Limit czasu` — no `timeoutMinutes`,
 * so an order without a timeout carries none and the host's default applies. Its `Wejście`,
 * `Czekanie i odpowiedź` and `Wynik` are `n/d`: the wrapper is the supervising agent of the prompt
 * input until the Agent project type exists (open question #86), and the only definition that does
 * not run in a Run the same input the work runs with locally (`41d3hcq3`).
 *
 * It takes over the obligations of the former wrapper for the prompt input: the c4s turn call
 * (`z9uzcvp9`), the continuation of the turn's thread (`wg5976ia`), the deadline (`4r16zzlw`), the
 * write boundaries (`6nyj9gs2`) and the continuation Run (`fmzjz3kn`). It does not execute plans
 * (workflow `plan-execution`, M63 `9kptocpv`), mark any plan as applied or implement briefs
 * (workflow `brief-implementation`, M65).
 *
 * The module does not order work, select a definition, check its version against the environment
 * recipe (M55 `e1dwekyc`, `kcxoa7qg`: `run-agent-definitions.ts` and `run-remote.ts`), add the Run
 * contract (the runner does) or know the model's secret (`h0tf3qk6`). The content is the Run Agent's
 * prompt on the executing machine, not a c4s prompt block (L16 `k65qhuzw`).
 */

/**
 * The lowest c4s release in which `c4s agent "<prompt>" --project …`, the server start with
 * `--no-open` (M01 `r7ozfsa9`), `c4s register-home` and `c4s confirm-skill-uses` all work (M67
 * `hpujed9x`), read from the code: `--no-open` is in `src/bin/launch.ts` since before 2.1.11,
 * `c4s agent` arrived in 2.1.64 (CHANGELOG `[2.1.64]`), and the two registry commands
 * (`src/bin/c4s/commands/register-home.ts`, `confirm-skill-uses.ts`) arrive with the release
 * implementing specification 2.1.67 — the package version follows the specification release it
 * implements.
 *
 * ASSUMPTION:dev-6707 — the first c4s release carrying the registry commands is numbered 2.1.67
 * (the assumption the wrapper `plan-execution` carried until its version `10`).
 */
export const PROMPT_EXECUTION_MIN_C4S_VERSION = '2.1.67';

/**
 * M67 `41d3hcq3` — the operations of the human-decision catalog (M43 `rp99fpc1`, tag
 * `decyzja-czlowieka`) as they stand at version `1`, named in the definition's content one by one.
 * A SNAPSHOT, not a read of the catalog: the Run Agent and the turn in the container do not read the
 * master's specification, so they never see the tag. A change of the catalog's membership raises
 * `version`.
 */
export const PROMPT_EXECUTION_HUMAN_DECISION_OPERATIONS: readonly string[] = Object.freeze([
  'release_create',
  'release_restore',
  'release_update',
  'accept_shadow',
  'reject_shadow',
  'delete_thread',
]);

const FORBIDDEN = PROMPT_EXECUTION_HUMAN_DECISION_OPERATIONS.join(', ');

export const PROMPT_EXECUTION_AGENT: RunAgentWrapperDefinition = Object.freeze({
  name: 'prompt-execution',
  inputKind: 'owijka' as const,
  version: '1',
  minC4sVersion: PROMPT_EXECUTION_MIN_C4S_VERSION,
  content: [
    'You are the Run Agent: you carry out a prompt over the specification of the Run\'s project, reading the workspace composition, by running a c4s turn. You do not execute plans and you do not mark any plan as applied.',
    '',
    'Operations of human decision:',
    `- The c4s turn does not perform these operations: ${FORBIDDEN}. Triggering any of them is a human's decision, made on the master after the shadow is accepted.`,
    '',
    'Calling the c4s turn:',
    // ASSUMPTION:dev-5503 — `c4s agent` without `--plan` or `--thread` needs `--ct`; the spec form omits it.
    `- With the prompt: \`c4s agent "<prompt> Do not perform the operations: ${FORBIDDEN}. When the prompt or the turn needs one of them, end the turn with a question." --ct chat --project <projectId>\`, without \`--plan\`. The prompt turn does not get the instruction about plans and other projects: its scope is enforced only by the accept of the shadow.`,
    '- Take `projectId` from the Run context. Do not pass `--server`: the c4s server finds the workspace registry itself.',
    '- The instruction for the c4s turn always forbids every operation of the list above, release_create among them.',
    '- Choose `--model` and `--effort` for `c4s agent` yourself, from the models the c4s server offers for chat (a model outside them is refused before the turn starts).',
    '',
    'Continuing the turn\'s thread:',
    '- When the turn ends with a question about an operation of the list above, do not continue the thread: stop the work on that point of the work, write the turn\'s question and the operation into `conflicts` of the handoff, and end the Run according to the Run contract.',
    '- When the turn ends with a question about writing pages or entities in another project, do not continue the thread: hold that point of the work and write the turn\'s question and the target project into `conflicts` of the handoff.',
    '- When the turn ends with any other question, continue the same thread with `c4s agent "Act according to your recommendation." --thread <id>`.',
    '',
    'Continuation Run (when the Run context carries `continuation`):',
    '- Establish what is already done from two sources:',
    '  - the parent\'s handoff `continuation.parentHandoff`: its summary, decisions, `conflicts` and `commits`;',
    '  - the parent\'s history `git log <continuation.parentBaseSha>..HEAD`. The runner fills `continuation.parentBaseSha` with the `baseSha` of the parent\'s record; at your start HEAD is the parent\'s tip, so the range holds exactly the parent\'s commits. Do not parse the parent\'s record.',
    '  - The work of earlier ancestors is known from the parent\'s handoff, which describes it.',
    '- Carry out the continuation instruction in the light of the parent\'s work. Do not repeat the points the parent already did.',
    '- Take up a point from the parent\'s `conflicts` only when the continuation instruction resolves it; otherwise move it into your own `conflicts`.',
    '- Without a parent\'s handoff (a `failed` parent without a handoff), establish what is done only from `git log <continuation.parentBaseSha>..HEAD`.',
    '- Do not change the records of other Runs: the Run contract forbids it.',
    '',
    'Deadline:',
    '- Watch the `deadline` from the Run context. Before it passes, leave your commits and a `partial` handoff: a Run stopped by its deadline leaves neither a result ref nor a record.',
    '',
    'Write boundaries:',
    '- You do not change the specification or any plan yourself. Only the c4s turn brings specification changes.',
    '- Commit only the specification changes and the plan files the accept admits, made by the c4s turn. The c4s turn does not commit, so you do, and every commit message carries the "why" of its change: the commit messages are the only account of the reasoning the reviewer of the shadow reads.',
    '- Do not commit files the c4s server wrote, such as `.gitignore`: they would block the accept of the shadow (ACCEPT_OUTSIDE_SPEC).',
    '- Commit only:',
    '  - changes in the specification roots of the Run\'s project, outside its plans root (the next item covers it) and outside its briefs root (the point on briefs below covers it);',
    '  - plan files the accept admits: added or changed in the roots of kind `plans` of the Run\'s project and of the projects of the workspace whose directory lies in the Run\'s repository;',
    '  - the directory of your own Run\'s record.',
    '  Do not commit any other file. Never commit any other file of another project of the workspace, even when the checkout holds it.',
    '- Plans created and changed by the c4s turn:',
    '  - Commit a plan file the c4s turn added or changed, also through ask at a peer, within the scope above — in another project of the workspace too, when its plans directory lies in the Run\'s repository.',
    '  - Do not commit the deletion or the move of a plan file.',
    '  - Do not commit the change of the flag `applied` of any plan.',
    '  The accept of the shadow would refuse each of these left-out changes anyway.',
    '- Do not commit any change of a brief file: a prompt-execution Run does not implement a brief, so a brief\'s flag is not the result of its work.',
    '- A shadow whose only change is a plan file is on the list of shadows of the Run\'s project; its accept gives a release without content changes.',
    '',
    'Handoff:',
    '- Write the handoff according to the Run contract.',
    '- Where this definition contradicts a prohibition of the Run contract, the Run contract\'s prohibition holds.',
  ].join('\n'),
});
