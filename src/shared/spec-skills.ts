/**
 * 2.1.9 (M52) — wire types shared by the server route and the settings card.
 */

/**
 * DTO `exposed-project-row` — one row of the list of projects exposed as a skill,
 * seen from the current project (2.2.8). The list also carries the access
 * entries with `skills:read` whose target is unavailable. An entry needs no
 * confirmation on the machine, so the row has no confirmation field.
 *
 *  - `ok` — the provider is in the workspace, ready, its type has
 *    `skill-exposure`, and it exposes a skill with a name and a description;
 *  - `unavailable` — in every other case.
 */
export type ExposedProjectStatus = 'ok' | 'unavailable';

export interface ExposedProjectRow {
  /**
   * The provider's `skill.name` — the skill's name in the registry and on the
   * listing; on an unavailable entry, the target id of the access entry.
   */
  name: string;
  /** The provider's `skill.description`; absent on an unavailable entry. */
  description?: string;
  /** The provider's project id — the key of the access entry. */
  projectId: string;
  /**
   * The slug of the provider's project type, from the type copy in the
   * workspace record — what the UI groups the row by. Absent on an
   * unavailable entry.
   */
  projectType?: string;
  /** Whether the `allow` of the current project's access entry toward the provider has `skills:read`. */
  uses: boolean;
  status: ExposedProjectStatus;
}

/**
 * DTO `fork-writing-style-request` — `POST /api/spec-skills/style-forks`, the
 * `rest` rendering of `fork_writing_style` (sheet `katalog-operacji-m52`, row 3).
 */
export interface ForkWritingStyleRequest {
  /**
   * Slug of the writing style from a plugin to copy; the local package gets the
   * same slug. It need not equal `config.writingStyle` — the operation does not
   * compare it with the active style (2.1.17).
   */
  slug: string;
}

/**
 * DTO `fork-writing-style-response` — the address of the copy (201). Echo-free:
 * the copy's content is never carried back.
 */
export interface ForkWritingStyleResponse {
  /** Slug of the package created in the `skills` root. */
  slug: string;
  /** Path of the package's `SKILL.md`, relative to the `skills` root. */
  path: string;
}

