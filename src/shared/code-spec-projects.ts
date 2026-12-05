/**
 * 2.1.93 (M64 — Code Spec Projects, L4) — the payload of
 * `GET /api/code-spec-projects` (endpoint `get-api-code-spec-projects`), the
 * `rest` rendering of the `list_code_spec_projects` operation. Shared by the
 * server route and the client (the settings card and the Spec briefs view).
 */

/**
 * M64 `d6q5w2hz` — the six statuses of an entry. The conditions live in the
 * module's domain (and in `listCodeSpecProjects`); consumers use the names only.
 */
export const CODE_SPEC_PROJECT_STATUSES = [
  'ready',
  'building',
  'needs-activation',
  'failed',
  'not-in-workspace',
  'no-briefs',
] as const;

export type CodeSpecProjectStatus = (typeof CODE_SPEC_PROJECT_STATUSES)[number];

/** DTO `code-spec-project-row` — one entry of `code.specProjects`, with one status. */
export interface CodeSpecProjectRow {
  /** The workspace project id, as it stands in the config file. */
  id: string;
  /** The name from the ready project's context; `null` in every other state. */
  name: string | null;
  /** The copy of the type from the project record; `null` at `not-in-workspace`. */
  projectType: string | null;
  status: CodeSpecProjectStatus;
}

/** One candidate: a workspace project whose type (copy in the record) has `briefs`. */
export interface CodeSpecProjectCandidate {
  id: string;
  /** The name from the ready project's context; `null` in every other state. */
  name: string | null;
  projectType: string;
}

/** DTO `code-spec-projects-response`. */
export interface CodeSpecProjectsResponse {
  /** The entries of `code.specProjects` in file order, without duplicates and without the current project's id. */
  projects: CodeSpecProjectRow[];
  /** Workspace projects whose type has `briefs`, outside the list and other than the current one, in composition order. */
  candidates: CodeSpecProjectCandidate[];
}

// 2.1.116 (M64): the spec projects work without a confirmation on the machine —
// the confirmation write (`PUT /api/code-spec-projects/confirmation`) and its
// two DTOs are gone, and so is the `confirmed` field of a row.
