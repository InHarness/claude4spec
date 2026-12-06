/**
 * 0.1.103 M22 — injected project identity for the generated external skills
 * (`c4s-spec-reader`, `c4s-brief-implementer`, `c4s-refactor`). Lets a
 * skill copied into a FOREIGN code repo (where `.claude4spec/` doesn't exist)
 * carry its address instead of relying on directory walk-up from the agent's
 * cwd. 2.1.0: the address is `--server <publicUrl> --project <id>` — no slug,
 * no directory; a skill generated after the spec repo moved is identical.
 *
 * 0.1.106: narrowed to just the identity — the three skills are now strictly
 * CLI-only (no filesystem fallback, no copy-paste MCP setup), so there's
 * nothing left needing an absolute path.
 */
export interface ExternalSkillContext {
  /** 2.1.0: `ProjectRecord.id` — the registry id, injected as `--project <id>`. */
  id: string;
  /**
   * `WorkspaceRecord.name`. `(workspace, id)` is the full identity of the
   * rendered set, but 2.1.14 (M22 `m22dserv`): it reaches neither the `c4s`
   * calls nor anywhere else in the skill text — with `--server` the server
   * implies its workspace.
   */
  workspace: string;
  /**
   * Effective `publicUrl` of the workspace — injected as `--server '<publicUrl>'`.
   * 2.1.14 (M22 `m22dserv`): carried WITHOUT trailing slashes, trimmed when the
   * context is built (`buildExternalSkillContext`), so an address with and
   * without `/` renders the same skill.
   */
  publicUrl: string;
  /**
   * 2.1.77 (M22 `m22dserv`, `8tvwx2ry`): the project's capability set.
   * 2.1.99 (M22 `s5l2ulpz`): the four fields above are the SOURCE project's
   * (`r1fh1q44`), never the requesting project's. 2.1.121: decides only the
   * sections of the texts that depend on entities (the entity reads of
   * `c4s-spec-reader` and `c4s-refactor`) — the skill set and Path 2 of
   * `c4s-refactor` follow {@link codebase}. Never reaches the text.
   */
  capabilities: ReadonlySet<string>;
  /**
   * 2.1.121 (M22 `s5l2ulpz`): the registry id of the CURRENT project when it
   * has the `briefs` capability; absent otherwise (and always absent in the
   * context `c4s install-skills` builds). Briefs live only in the codebase
   * project, so the brief commands (`list-briefs`, `get-brief`,
   * `mark-brief-implemented`, `create-brief`, `agent --ct brief`) carry
   * `--project <codebase>`, while the specification commands keep
   * `--project <id>`. Its presence decides the skill set (the two implementers)
   * and Path 2 of `c4s-refactor` (`8tvwx2ry`).
   */
  codebase?: string;
}

/**
 * 0.1.104 M22 — the skills renderable via `buildExternalSkillsBundle`.
 * 2.1.99 (M22 `s5l2ulpz`): four — the short form is the one selection slug of
 * every path (`--skills`, `?skills=`, the local-save `skills`); the `c4s-*`
 * names are package directory names, not selection slugs.
 */
export type SkillSlug = 'spec-reader' | 'brief-implementer' | 'refactor' | 'workflow-implementer';

/** relPath (e.g. `c4s-spec-reader/SKILL.md`) -> file content. No disk writes, no side effects. */
export type FileSet = Map<string, string>;

/** Metadata-only summary for `GET /api/external-skills` — no SKILL.md content. */
export interface ExternalSkillSummary {
  slug: SkillSlug;
  name: string;
  description: string;
}

/**
 * 2.1.99 (M22 `r1fh1q44`, DTO `external-skills-list-response`) — the source
 * project of the specification the set is rendered for: the current project,
 * or — in a code project — one of its assigned specifications.
 */
export interface ExternalSkillsSourceProject {
  /** The registry id — the `--project` of the CLI note. */
  id: string;
  /** The display name — the source-project note. */
  name: string;
}

/** DTO `external-skills-list-response` (2.1.99). */
export interface ExternalSkillsListResponse {
  /** The skills of the set, zero to four. */
  skills: ExternalSkillSummary[];
  /**
   * 2.1.99: the source project the set is rendered for; `null` when there is
   * none — `skills` is then empty. Replaces the 2.1.0 `projectId`.
   */
  sourceProject: ExternalSkillsSourceProject | null;
}

/**
 * 2.1.99 (M22 `ix972143`, DTO `save-external-skills-locally-request`) — the body of
 * `POST /api/external-skills/local`. Omitted `skills` = the whole set; an empty
 * array or a slug outside the current project's set refuses the whole call.
 */
export interface SaveExternalSkillsLocallyRequest {
  /** Short selection slugs (`spec-reader`, `brief-implementer`, `refactor`, `workflow-implementer`). */
  skills?: SkillSlug[];
}

/** One saved package of {@link SaveExternalSkillsLocallyResponse}. */
export interface SavedExternalSkill {
  /** The short selection slug. */
  slug: string;
  /** The files written, relative to the `skills` root (`<package>/...`). */
  files: string[];
}

/**
 * 2.1.99 (DTO `save-external-skills-locally-response`) — one entry per saved
 * package; an empty set (no source project) is `skills: []`, nothing written.
 */
export interface SaveExternalSkillsLocallyResponse {
  skills: SavedExternalSkill[];
}
