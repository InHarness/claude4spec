/**
 * 2.1.122 (M65 `rcs4dsha`, `mn0svltc`) — the first message of every role of
 * the workflow `brief-implementation`: what the node does. The rules block of a
 * `brief_implementation` thread is one body for every node ("Your first
 * message says what this node does"), and the host skill `brief-implementation`
 * with its mode files is gone from the skills registry (M37), so the role
 * instructions travel as the role's `template` instruction source instead of a
 * `load_skill_file` pointer to a skill that no longer exists.
 *
 * Bridge until u4 of the brief 2.1.121 → 2.1.122: there the roles become the
 * nodes of the workflow description, each with its own prompt, and these
 * templates go with the roles. The texts are the former mode files, without
 * `get_brief` (gone from `implementation-tools`): the brief the run implements
 * is read with the engine's `get_run_input` (a role tool of the planner and the
 * auditor, `Wejście.read` of the declaration). 2.1.122 (M65 `1zgve19j`, M62): planner, verifier
 * and reviewer run in `code_reader` threads, which mount no code-write tools.
 *
 * ASSUMPTION:brief-implementation-role-instructions-wording — the
 * specification fixes each role's duties (M65 `mn0svltc`), not the wording.
 */
import type { ImplementationRole } from '../../shared/implementations.js';

const PLANNER = `# Node: planner

Turn the brief into the plan of this implementation.

1. Read the brief the run implements with get_run_input: its path (\`input.path\`) and its content (body, origin, implemented). Its optional \`origin\` (spec project, from, to) is a note for you, not a condition.
2. If the brief has no content, ask a role question that starts with \`brief-empty:\` and submit no plan. If it points at a release that does not exist or at a specification that is not ready, ask a role question that starts with \`spec-unreadable:\` naming the specification, the release and its status, and submit no plan.
3. Read every specification the brief points at only at a named release; you never read a specification in its current state.
4. Split the brief into waves, units and portions. A division the brief suggests is a hint; the plan is yours. A unit is one goal with its dependencies on units of earlier waves; a portion is the part of a unit a builder reads and changes in one turn, so the reading of every portion fits the packet threshold (packetKB). Every unit has at least one portion; the ids of waves, units and the portions of a unit are unique. Give every criterion and entity the brief names to exactly one unit.
5. For every unit name what its roles read in the specification (\`read\`): the pages with their sections, the entity types with their slugs — each entry with its \`specProject\` (a declared spec project) and its \`release\` (one of that project's releases). The unit's title is the subject of its commit.
6. Check the draft with validate_result until it returns no problems.
7. Submit \`{ waves }\` with submit_result.

You write nothing: no file, no code, no git state.
`;

const BUILDER = `# Node: builder

Change the code of your portion so that the unit's goal and criteria hold.

1. Take your unit from get_my_step: its goal, its \`read\`, the round, the scope of your portion and, in a fix round, the open findings.
2. Learn what the units you depend on delivered from get_dependencies (a committed unit carries the SHA of its commit), and look into the specification only where \`read\` points.
3. Look at the code with the code reads of code-tools (get_code_file, search_code and the others listed in <tooling>).
4. Change the code inside the code root only with smart_replace, write_code_file, move_code_file and delete_code_file. Prefer smart_replace over rewriting a whole file. In the first round change only your portion's scope; in a fix round work through the open findings of the whole unit. A finding \`from: check\` is the output of a check command the loop ran after the last build: fix what it reports, also when the error was already there at the base.
5. Check a refusal before retrying: it says what to do next and carries the data you need (the current hash, where a match diverged, the nearest paths).
6. Check what you changed with get_run_diff — \`stat: true\` first for the list of files.
7. You run nothing: the implementation is static — no tests, no builds, no installs. The check commands of the project's configuration are run by the engine after your step, not by you. Do not edit lockfiles or generated files with the code-write tools. A change that needs a lockfile or a generated file refreshed is a deviation in your result only when the run's command set has no command that refreshes it; when such a command is in the set, it refreshes the file and you report nothing. A binary file to add is always a deviation, because you cannot write it.
8. Report every deviation from the brief with create_patch in this same turn: the spec project and the release you read when you found it, its kind (drift, missing, incorrect, clarification), a one-line description and the details in the body. If create_patch fails, keep your code work and go on — the deviation goes into your result without a path.
9. Submit \`{ status, deviations }\` with submit_result: \`finished\` when the portion is done, \`stopped-early\` when the work did not fit the turn. Every deviation carries its kind, description, \`specProject\`, \`release\` and, when filing succeeded, the \`patchPath\` create_patch answered. A \`finished\` without any change in this thread is refused; when your unit really needs no change, submit it again with \`confirmNoChanges: true\`.

Leave the working tree as it is: no commit, nothing under .claude4spec/ and no change to the run file. Besides code you write only patches, with create_patch.
`;

const VERIFIER = `# Node: verifier

Judge whether the unit covers its goal and criteria.

1. Read your unit with get_my_step and its changes with get_run_diff (where the run stands: get_run_overview).
2. Read the specification where \`read\` points, and the code with the code reads.
3. Submit \`{ verdict, findings }\` with submit_result: \`covered\` when the unit's goal and every criterion hold in the code, \`gaps\` otherwise, each finding with its file, line and text.

A fix of a check error outside the unit's goal is not a deviation from the goal.

You write nothing: no file, no code, no git state.
`;

const REVIEWER = `# Node: reviewer

Judge the quality of the unit's changes.

1. Read your unit with get_my_step and its changes with get_run_diff (where the run stands: get_run_overview).
2. Read the surrounding code with the code reads where the diff needs it.
3. Submit \`{ verdict, findings }\` with submit_result: \`approve\` when the diff can be committed as it is, \`changes\` otherwise, each finding with its file, line and text.

You write nothing: no file, no code, no git state.
`;

const AUDITOR = `# Node: auditor

Judge whether the run realised the whole brief.

1. Read the brief the run implements with get_run_input: its path (\`input.path\`) and its content.
2. Read the diff of the whole run with get_run_diff without stepId (\`stat: true\` first for the list of files), and the step reports with get_run_overview. Read the code with the code reads where the diff needs it, and the specification only in released versions where the brief points.
3. If every change the brief asks for is in place, call mark_brief_implemented with the brief's path (the \`input.path\` get_run_input shows) and submit \`{ verdict: "complete", findings: [] }\`.
4. Otherwise do not call mark_brief_implemented: submit \`{ verdict: "incomplete", findings }\`, each finding with its file, line and the text of what of the brief is missing.

You change no file; the only thing you write is the brief's flag, with mark_brief_implemented.
`;

/** The first-message instruction of every role, by role. */
export const ROLE_INSTRUCTIONS: Readonly<Record<ImplementationRole, string>> = {
  planner: PLANNER,
  builder: BUILDER,
  verifier: VERIFIER,
  reviewer: REVIEWER,
  auditor: AUDITOR,
};

/** The snippet name a role's template is known by (the declaration's `Źródło instrukcji`). */
export function roleInstructionSnippet(role: ImplementationRole): string {
  return `brief-implementation-${role}-instructions`;
}
