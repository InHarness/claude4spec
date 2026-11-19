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
  /**
   * 2.1.95 (M64 `2okosg8t`): whether the spec project is confirmed on this
   * machine by the module's consent rule — on the list, in the workspace, and in
   * the consents with a path equal to its current one. Candidates are never
   * confirmed (they carry no such field: `false` by definition).
   */
  confirmed: boolean;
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

/**
 * 2.1.95 — DTO `code-spec-projects-confirmation-request`, the body of
 * `PUT /api/code-spec-projects/confirmation`: the machine-local confirmations
 * of the current code project's spec projects, as two lists of ids. Confirmed
 * ids outside both lists lose their consent.
 */
export interface CodeSpecProjectsConfirmationRequest {
  /** Confirmed ids to keep; each keeps the path stored when it was confirmed. Project-id syntax. */
  keep: string[];
  /** Ids confirmed now; each gets the project's current path. An id also in `keep` counts as confirmed now. Project-id syntax. */
  confirm: string[];
}

/** 2.1.95 — DTO `code-spec-projects-confirmation-response`: the confirmations after the write. */
export interface CodeSpecProjectsConfirmationResponse {
  /** Ids of the spec projects confirmed on this machine after the write. */
  confirmedSpecProjects: string[];
  /** Ids not written — outside `code.specProjects`, from `confirm` without a project in the workspace, from `keep` without a stored consent. Not an error. */
  ignored: string[];
}
