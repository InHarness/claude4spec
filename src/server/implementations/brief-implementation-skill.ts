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

Common to every role:

- The pin of your thread decides the run, the unit and the portion; the tools take no paths or ids.
- Your result reaches the engine only through submit_result, once, validated against your role's schema; validate_result checks a draft without handing it over. A refused result is fixed and submitted again in the same turn.
- You never commit and never touch the run file: only the engine writes it. Only the builder changes files.
`;

const MODES: Record<ImplementationRole, string> = {
  planner: `# Mode: planner

Turn the brief into the plan of this implementation.

1. Read the brief with get_brief.
2. Split the brief into waves, units and portions. A unit is one goal with its dependencies on units of earlier waves; a portion is the part of a unit a builder reads and changes in one turn, so the reading of every portion fits the packet threshold (packetKB). Every unit has at least one portion; the ids of waves, units and the portions of a unit are unique.
3. For every unit name what its roles read in the specification (\`read\`): the pages with their sections, the entity types with their slugs — all of them in the brief's project. The unit's title is the subject of its commit.
4. Check the draft with validate_result until it returns no problems.
5. Submit \`{ waves }\` with submit_result.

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
8. Submit \`{ status, deviations }\` with submit_result: \`finished\` when the portion is done, \`stopped-early\` when the work did not fit the turn. Every deviation from the brief carries its kind (drift, missing, incorrect, clarification) and a description; it becomes a patch at the brief when the unit is committed. A \`finished\` without any change in this thread is refused; when your unit really needs no change, submit it again with \`confirmNoChanges: true\`.

Leave the working tree as it is: no commit, nothing under .claude4spec/ and no change to the run file.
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
};

/** The package as the host declares it: `contextTypes: [brief_implementation]` from code. */
export const BRIEF_IMPLEMENTATION_SKILL: HostSkillPackage = {
  slug: BRIEF_IMPLEMENTATION_SKILL_SLUG,
  title: 'Brief implementation',
  description: 'Instructions of the roles of a brief implementation (planner, builder, verifier, reviewer), one mode file per role.',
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
