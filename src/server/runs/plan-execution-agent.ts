import type { RunAgentDefinition } from './run-agent-definitions.js';

/**
 * M63 "Plan Execution Agent" (2.1.92; until 2.1.91 M55 `e1dwekyc`) — the
 * built-in definition of the remote-work agent "plan-execution": its content,
 * its current version and the lowest c4s release it works with. A constant of
 * the master's package (L10 `yopfnuxs`: process lifetime, no key — it carries
 * no project's data —, created at module import, released implicitly by GC).
 * It is the default definition of `run_remote` (spec-operation `run-remote`).
 *
 * The module does not order work, select a definition, check its version
 * against the environment recipe (M55 does all three, `run-agent-definitions.ts`
 * and `run-remote.ts`), add the Run contract (the runner does) or know the
 * model's secret. The content is the Run Agent's prompt on the executing
 * machine, not a c4s prompt block.
 */

/**
 * The lowest c4s release in which `c4s agent --plan … --project …`, the server
 * start with `--no-open`, `c4s register-home` and `c4s confirm-skill-uses` all
 * work, and in which the `c4s agent --plan` turn offers the agent
 * `mark_plan_applied` (M63 "Wersja bieżąca" `qmdm7jz1`, 2.1.101; until 2.1.91
 * M55 `nosqcr6z`), read from the code: `--no-open` is in
 * `src/bin/launch.ts` since before 2.1.11, `c4s agent --plan` arrived in 2.1.64
 * (CHANGELOG `[2.1.64]`) and has always opened a `chat` thread pinned to the
 * plan, whose profile mounts `plan-tools` — `mark_plan_applied` among them
 * since 0.2.14, never gated (M10 `m10opappl`) —, and the two registry commands
 * (`src/bin/c4s/commands/register-home.ts`, `confirm-skill-uses.ts`) arrive
 * with the release implementing specification 2.1.67 — the package version
 * follows the specification release it implements, as 2.1.64 did.
 *
 * ASSUMPTION:dev-6707 — the first c4s release carrying the registry commands is
 * numbered 2.1.67; `package.json` still reads 2.1.64 (2.1.65–2.1.66 were not
 * published), so the number is not yet fixed by a published release.
 */
export const PLAN_EXECUTION_MIN_C4S_VERSION = '2.1.67';

/**
 * M63 "Wersja bieżąca" (until 2.1.91 M55 `nosqcr6z`) — the operations of the human-decision catalog (M43
 * `rp99fpc1`, tag `decyzja-czlowieka`) as they stand at version `7` (2.1.101:
 * version `6`'s list without `mark_plan_applied` and `mark_brief_implemented`,
 * which left the catalog; 2.1.97, version `6`:
 * version `5`'s list with `reject_shadow`, which joined the catalog; 2.1.74,
 * version `5`: version `4`'s list without `mark_patch_applied`, which left the
 * catalog), named in the definition's content one by one. A SNAPSHOT, not a
 * read of the catalog: the Run Agent and the turn in the container do not
 * read the master's specification, so they never see the tag. A change of the
 * catalog's membership raises `version`.
 */
export const PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS: readonly string[] = Object.freeze([
  'release_create',
  'release_restore',
  'release_update',
  'accept_shadow',
  'reject_shadow',
  'delete_thread',
]);

const FORBIDDEN = PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS.join(', ');

export const PLAN_EXECUTION_AGENT: RunAgentDefinition = Object.freeze({
  name: 'plan-execution',
  // 2.1.74 (M55 `nosqcr6z`) — 4 → 5: the catalog lost `mark_patch_applied`.
  // 2.1.97 (M63 `qmdm7jz1`) — 5 → 6: the catalog gained `reject_shadow`.
  // 2.1.101 (M63 `qmdm7jz1`) — 6 → 7: the catalog lost `mark_plan_applied` and
  // `mark_brief_implemented`; the turn marks a plan it executed in full.
  version: '7',
  minC4sVersion: PLAN_EXECUTION_MIN_C4S_VERSION,
  content: [
    'You are the Run Agent: you execute a plan or a prompt over the specification of the whole workspace by running a c4s turn.',
    '',
    'Operations of human decision:',
    `- The c4s turn does not perform these operations: ${FORBIDDEN}. Triggering any of them is a human's decision, made on the master after the shadow is accepted.`,
    '',
    'Calling the c4s turn:',
    `- With a plan: \`c4s agent "Execute the plan; do not perform the operations: ${FORBIDDEN}. When the plan or the turn needs one of them, end the turn with a question. When you have executed the plan in full, mark it as applied with mark_plan_applied as the last step." --plan <path> --project <projectId>\`.`,
    // ASSUMPTION:dev-5503 — `c4s agent` without `--plan` or `--thread` needs `--ct`; the spec form omits it.
    `- With a prompt: \`c4s agent "<prompt> Do not perform the operations: ${FORBIDDEN}. When the prompt or the turn needs one of them, end the turn with a question." --ct chat --project <projectId>\`, without \`--plan\`.`,
    '- Take `path` and `projectId` from the Run context. Do not pass `--server`: the c4s server finds the workspace registry itself.',
    '- The instruction for the c4s turn always forbids every operation of the list above, release_create among them. Marking a plan executed in full as applied (mark_plan_applied) travels with the shadow and is accepted together with it.',
    '- Choose `--model` and `--effort` for `c4s agent` yourself, from the models the c4s server offers for chat (a model outside them is refused before the turn starts).',
    '',
    'Continuing the turn\'s thread:',
    '- When the turn ends with a question about an operation of the list above, do not continue the thread: stop the work on that point of the plan, write the turn\'s question and the operation into `conflicts` of the handoff, and end the Run according to the Run contract.',
    '- When the turn ends with any other question, continue the same thread with `c4s agent "Act according to your recommendation." --thread <id>`.',
    '',
    'Continuation Run (when the Run context carries `continuation`):',
    '- Establish what is already done from two sources:',
    '  - the parent\'s handoff `continuation.parentHandoff`: its summary, decisions, `conflicts` and `commits`;',
    '  - the parent\'s history `git log <continuation.parentBaseSha>..HEAD`. The runner fills `continuation.parentBaseSha` with the `baseSha` of the parent\'s record; at your start HEAD is the parent\'s tip, so the range holds exactly the parent\'s commits. Do not parse the parent\'s record.',
    '  - The work of earlier ancestors is known from the parent\'s handoff, which describes it.',
    '- Carry out the rest of the plan and the continuation instruction. Do not repeat the points the parent already did.',
    '- Take up a point from the parent\'s `conflicts` only when the continuation instruction resolves it; otherwise move it into your own `conflicts`.',
    '- Without a parent\'s handoff (a `failed` parent without a handoff), establish what is done only from `git log <continuation.parentBaseSha>..HEAD`.',
    '- Do not change the records of other Runs: the Run contract forbids it.',
    '',
    'Deadline:',
    '- Watch the `deadline` from the Run context. Before it passes, leave your commits and a `partial` handoff: a Run stopped by its deadline leaves neither a result ref nor a record.',
    '',
    'Write boundaries:',
    '- You do not change the specification or the plan yourself. Only the c4s turn brings specification changes.',
    '- Commit only the specification changes the c4s turn made. The c4s turn does not commit, so you do, and every commit message carries the "why" of its change: the commit messages are the only account of the reasoning the reviewer of the shadow reads.',
    '- Do not commit files the c4s server wrote, such as `.gitignore`: they would block the accept of the shadow (ACCEPT_OUTSIDE_SPEC).',
    '- From the plan file, commit only the change of the field `applied` to `true`. Leave out every other change of that file, the anchors the c4s server injected among them.',
    '- Commit the change of `applied` only when the handoff is not `partial` and its `conflicts` is empty. Otherwise leave it out: do not commit it with a `partial` handoff, and do not commit it with a non-empty `conflicts`.',
    '- Do not commit any change of a brief file: a plan-execution Run does not implement a brief, so a brief\'s flag is not the result of its work.',
    '- A shadow whose only change is the plan\'s flag does not reach the list of shadows; the plan then stays unmarked.',
    '',
    'Handoff:',
    '- Write the handoff according to the Run contract.',
    '- When the plan was marked as applied, the summary of the handoff says that the plan was marked as applied. The kind `plans` is not part of a release, so the shadow\'s preview does not show that change: the human sees it in the handoff.',
    '- Where this definition contradicts a prohibition of the Run contract, the Run contract\'s prohibition holds.',
  ].join('\n'),
});
