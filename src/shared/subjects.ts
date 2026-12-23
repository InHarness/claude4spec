/**
 * 2.2.8 — L24 `Subjects`, implemented by M77 (`5vfx9tqw`): the subject ids the
 * host declares, kept in one place for the server and the client.
 *
 * A subject is a thing of a project, of the workspace or of the host that
 * operations act on. Its id is kebab-case, plural, English and unique; the same
 * literal stands in a cell (`subject:action`), in the `subjects` of a project
 * type, in an operation record and in the `access` key. For a subject with a
 * root it equals the root kind. `host` is reserved for the implementor (M77).
 *
 * The registry itself (owners, scope, root, artifact, `inEveryType`, `requires`
 * and the start validation `SUBJECT_REGISTRY_INVALID`) lives on the server, in
 * `server/project-types/capabilities.ts`. 2.2.26 (M77 `v7127atc`): a subject's
 * `requires` (`wymaga`) is written in the requirement grammar — items joined by
 * `+` into groups, groups joined by `|`; every item of every group is a
 * declared subject or switch and the graph with an edge to every item has no
 * cycle, or the start stops with `SUBJECT_REGISTRY_INVALID`.
 */

export const PAGES_SUBJECT = 'pages' as const;
export const ENTITIES_SUBJECT = 'entities' as const;
export const PLANS_SUBJECT = 'plans' as const;
export const BRIEFS_SUBJECT = 'briefs' as const;
export const PATCHES_SUBJECT = 'patches' as const;
export const RELEASES_SUBJECT = 'releases' as const;
export const SKILLS_SUBJECT = 'skills' as const;
/** 2.2.8 — the former capability `code-root` (M62). */
export const SOURCES_SUBJECT = 'sources' as const;
/** 2.2.8 — the former `run-commands` (M68): the `commands` key, the command executor. */
export const COMMANDS_SUBJECT = 'commands' as const;
export const WORKFLOW_SUBJECT = 'workflow' as const;
export const WORKFLOW_RUNS_SUBJECT = 'workflow-runs' as const;
/**
 * 2.2.30 (M66 `4s4i9ntm`, `7w38upm7`) — the state of a workflow run (its
 * overview: state, cursor, `waiting`, `endReason`, instance statuses and
 * results), a subject apart from the run's content. Scope `project`, no root,
 * `inEveryType`; its cell `workflow-run-states:read` is `open` in every
 * project type, while diff and input stay on `workflow-runs:read`.
 */
export const WORKFLOW_RUN_STATES_SUBJECT = 'workflow-run-states' as const;
export const THREADS_SUBJECT = 'threads' as const;
export const CONSULTATIONS_SUBJECT = 'consultations' as const;
export const PROJECTS_SUBJECT = 'projects' as const;
export const REMOTE_RUNS_SUBJECT = 'remote-runs' as const;
export const SHADOWS_SUBJECT = 'shadows' as const;
/** M77 `61dn4q96` — the host's registries and validators; touches no project. */
export const HOST_SUBJECT = 'host' as const;

/**
 * 2.2.8 (L3 `g8adono9`, M43 `l3route0`) — every subject id the host declares,
 * as a closed literal union: the value set of an operation record's
 * `przedmiot` and of the `przedmiot` of each of its `cele`.
 */
export const HOST_SUBJECT_IDS = [
  PAGES_SUBJECT,
  ENTITIES_SUBJECT,
  PLANS_SUBJECT,
  BRIEFS_SUBJECT,
  PATCHES_SUBJECT,
  RELEASES_SUBJECT,
  SKILLS_SUBJECT,
  SOURCES_SUBJECT,
  COMMANDS_SUBJECT,
  WORKFLOW_SUBJECT,
  WORKFLOW_RUNS_SUBJECT,
  WORKFLOW_RUN_STATES_SUBJECT,
  THREADS_SUBJECT,
  CONSULTATIONS_SUBJECT,
  PROJECTS_SUBJECT,
  REMOTE_RUNS_SUBJECT,
  SHADOWS_SUBJECT,
  HOST_SUBJECT,
] as const;

/** A subject id of {@link HOST_SUBJECT_IDS}. */
export type SubjectId = (typeof HOST_SUBJECT_IDS)[number];

/** The switch `multi-root` (M01 `9t587fj1`). */
export const MULTI_ROOT_SWITCH = 'multi-root' as const;
/** The switch `skill-exposure` (M52); requires `pages`. */
export const SKILL_EXPOSURE_SWITCH = 'skill-exposure' as const;

/**
 * 2.2.8 (brief §1.1) — the former capability `code-write` is gone: brief
 * implementation requires the subjects `sources` + `commands` + `briefs`, and
 * code writing is the cell `sources:write` of the `brief_implementation` row.
 */
export const BRIEF_IMPLEMENTATION_REQUIRES: readonly string[] = [SOURCES_SUBJECT, COMMANDS_SUBJECT, BRIEFS_SUBJECT];

/** `true` when a project's Capability Model admits brief implementation. */
export function admitsBriefImplementation(
  model: { has(name: string): boolean } | readonly string[] | undefined,
): boolean {
  if (!model) return false;
  const has = (s: string): boolean =>
    Array.isArray(model) ? (model as readonly string[]).includes(s) : (model as { has(name: string): boolean }).has(s);
  return BRIEF_IMPLEMENTATION_REQUIRES.every(has);
}
