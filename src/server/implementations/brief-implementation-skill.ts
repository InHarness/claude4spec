/**
 * 2.1.103 (M65 `1zgve19j`, `hjyxv7m3`; M37 `fgehgc8h`, `zscui1qz`) — the
 * built-in skill `brief-implementation`: the instructions of the four roles of
 * a brief implementation, one mode file per role (`modes/<role>.md`), read by
 * the role thread through `load_skill_file("brief-implementation",
 * "modes/{role}.md")` (the first line of its rules body).
 *
 * The role instructions are a skill, not rules in the prompt: the prompt
 * carries only the role, its result and its turn invariant
 * (`szablon-interaction-context-brief-implementation`). The package is
 * carried by the host's own source (`host`), which no plugin and no project
 * can edit, and is listed only in `brief_implementation` turns.
 *
 * 2.1.106 (M65 `1zgve19j`, `iwlvtnj7`): the builder's mode file names only
 * the code-write tools of its role for changing code, and mentions neither a
 * shell nor a built-in tool.
 *
 * 2.1.109 (M65 `mn0svltc`, `iwlvtnj7`): the builder fixes findings `from:
 * check` (also errors already at the base) and runs nothing — the loop runs
 * the configured checks after its step; the verifier does not count a fix of a
 * check error outside the unit's goal as a deviation.
 *
 * 2.1.117 (M65 `q1eqh2kp`; M68 `0gigzc06`, `vojvlrvo`): a change that needs a
 * lockfile or a generated file refreshed is a builder's deviation only when
 * the run's command set has no command that refreshes it; a binary file to
 * add stays a deviation always.
 *
 * 2.1.107 (M65 `on2dufms`): the files name the implementation file, never the
 * directory of its root — that directory is the registry entry's of the
 * `implementations` kind, not a literal of this package.
 *
 * 2.1.115 (M65 `y25ecgwj`, `5zaq4wxl`): the roles are the roles of the
 * workflow `brief-implementation` run by the M66 engine (`./workflow.ts`). A
 * role thread is a sub-thread pinned to a step of the run; the files name the
 * engine's tools of the role (`get_my_step`, `validate_result`,
 * `submit_result`, `get_run_overview`, `get_run_diff`) next to the role
 * server's own (`get_brief`, `get_dependencies`, the code-write tools), and
 * no implementation file: the run file is the engine's.
 *
 * 2.1.121 (M65 `1zgve19j`, `mn0svltc`, `q1eqh2kp`): a fifth mode file,
 * `modes/auditor.md` — the role assessing the whole run, which compares the
 * brief with the run's diff and marks it with `mark_brief_implemented` at
 * `complete`. The planner reads the brief of this project's `briefs` root,
 * gives every criterion and entity to exactly one unit, names a spec project
 * and a release in every `read` and raises `brief-empty` / `spec-unreadable`
 * with a role question; the builder files every deviation with `create_patch`
 * in its own turn and reports the patch's path in its result.
 *
 * ASSUMPTION:brief-implementation-skill-wording — the specification fixes the
 * package's shape (slug, mode files per role, `contextTypes`) and each role's
 * duties (M65 `mn0svltc`), not the wording of the files; the text below is
 * the implementer's, built from those duties and the role result schemas.
 */
import type { HostSkillPackage, HostSkillSource, SkillRegistry } from '../services/skill-registry.js';
import { BRIEF_IMPLEMENTATION_CONTEXT_TYPE, IMPLEMENTATION_ROLES, type ImplementationRole } from '../../shared/implementations.js';

import { BRIEF_IMPLEMENTATION_SKILL_SLUG } from '../services/system-prompt/compositions/brief-implementation.js';

export { BRIEF_IMPLEMENTATION_SKILL_SLUG };

/** The mode file of a role, as the rules body names it. */
export function roleModeFile(role: ImplementationRole): string {
  return `modes/${role}.md`;
}

const SKILL_BODY = `# Brief implementation — role instructions

You are one role thread of a run of the workflow brief-implementation, executed by the c4s workflow engine. The engine opens one thread per step of the run (a wave is a group, a unit a step, a portion a part of the step), pins it to the run, your role and your step, and reads your result from submit_result. You never see the run's other threads.

Open the mode file of your role and follow it:

- planner — ${roleModeFile('planner')}
- builder — ${roleModeFile('builder')}
- verifier — ${roleModeFile('verifier')}
- reviewer — ${roleModeFile('reviewer')}
- auditor — ${roleModeFile('auditor')}

Common to every role:

- The pin of your thread decides the run, the unit and the portion; the tools take no paths or ids.
- The brief is in this project's briefs. A specification is read only in released versions (a declared spec project at a named release), never in its current state.
- Your result reaches the engine only through submit_result, once, validated against your role's schema; validate_result checks a draft without handing it over. A refused result is fixed and submitted again in the same turn.
- You never commit and never touch the run file: only the engine writes it. Only the builder changes code, and besides code it writes only patches (create_patch); the auditor writes only the brief's flag (mark_brief_implemented).
`;

const MODES: Record<ImplementationRole, string> = {
  planner: `# Mode: planner

Turn the brief into the plan of this implementation.

1. Read the brief with get_brief. Its optional \`origin\` (spec project, from, to) is a note for you, not a condition.
2. If the brief has no content, ask a role question that starts with \`brief-empty:\` and submit no plan. If it points at a release that does not exist or at a specification that is not ready, ask a role question that starts with \`spec-unreadable:\` naming the specification, the release and its status, and submit no plan.
3. Take the names of the releases of every specification the brief points at from get_spec_project_scope; you never read a specification in its current state.
4. Split the brief into waves, units and portions. A division the brief suggests is a hint; the plan is yours. A unit is one goal with its dependencies on units of earlier waves; a portion is the part of a unit a builder reads and changes in one turn, so the reading of every portion fits the packet threshold (packetKB). Every unit has at least one portion; the ids of waves, units and the portions of a unit are unique. Give every criterion and entity the brief names to exactly one unit.
5. For every unit name what its roles read in the specification (\`read\`): the pages with their sections, the entity types with their slugs — each entry with its \`specProject\` (a declared spec project) and its \`release\` (one of that project's releases). The unit's title is the subject of its commit.
6. Check the draft with validate_result until it returns no problems.
7. Submit \`{ waves }\` with submit_result.

You write nothing: no file, no code, no git state.
`,
  builder: `# Mode: builder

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
`,
  verifier: `# Mode: verifier

Judge whether the unit covers its goal and criteria.

1. Read your unit with get_my_step and its changes with get_run_diff (where the run stands: get_run_overview).
2. Read the specification where \`read\` points, and the code with the code reads.
3. Submit \`{ verdict, findings }\` with submit_result: \`covered\` when the unit's goal and every criterion hold in the code, \`gaps\` otherwise, each finding with its file, line and text.

A fix of a check error outside the unit's goal is not a deviation from the goal.

You write nothing: no file, no code, no git state.
`,
  reviewer: `# Mode: reviewer

Judge the quality of the unit's changes.

1. Read your unit with get_my_step and its changes with get_run_diff (where the run stands: get_run_overview).
2. Read the surrounding code with the code reads where the diff needs it.
3. Submit \`{ verdict, findings }\` with submit_result: \`approve\` when the diff can be committed as it is, \`changes\` otherwise, each finding with its file, line and text.

You write nothing: no file, no code, no git state.
`,
  auditor: `# Mode: auditor

Judge whether the run realised the whole brief.

1. Read the brief with get_brief.
2. Read the diff of the whole run with get_run_diff without stepId (\`stat: true\` first for the list of files), and the step reports with get_run_overview. Read the code with the code reads where the diff needs it, and the specification only in released versions where the brief points.
3. If every change the brief asks for is in place, call mark_brief_implemented with the brief's path (the \`input.path\` get_run_overview shows) and submit \`{ verdict: "complete", findings: [] }\`.
4. Otherwise do not call mark_brief_implemented: submit \`{ verdict: "incomplete", findings }\`, each finding with its file, line and the text of what of the brief is missing.

You change no file; the only thing you write is the brief's flag, with mark_brief_implemented.
`,
};

/** The package as the host declares it: `contextTypes: [brief_implementation]` from code. */
export const BRIEF_IMPLEMENTATION_SKILL: HostSkillPackage = {
  slug: BRIEF_IMPLEMENTATION_SKILL_SLUG,
  title: 'Brief implementation',
  description: 'Instructions of the roles of a brief implementation (planner, builder, verifier, reviewer, auditor), one mode file per role.',
  version: 1,
  language: 'en',
  contextTypes: [BRIEF_IMPLEMENTATION_CONTEXT_TYPE],
  content: SKILL_BODY,
  files: Object.fromEntries(IMPLEMENTATION_ROLES.map((role) => [roleModeFile(role), MODES[role]])),
};

/**
 * Pushes the M65 package into the `host` source of one project's registry
 * (registering the source when no other module did yet — 2.1.121, the source
 * is shared with M21's `brief-authoring`). Called by the project context when
 * M65 is mounted (`code-write`).
 */
export function registerBriefImplementationSkill(registry: SkillRegistry): HostSkillSource {
  return registry.registerHostPackages([BRIEF_IMPLEMENTATION_SKILL]);
}
