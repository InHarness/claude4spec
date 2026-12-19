/**
 * 2.2.8 (M77 `m5rt1n64`, M26 `hozcm4w5`) — what the activation hands the
 * config file's step `5 → 6` (`migrateConfigToV6`) about the workspace: the
 * project's own id and the resolution of a `skill.uses` name to the ids of the
 * workspace projects that expose a skill under it (M52 `ybbal0vf`). The
 * exposures come from the M31 project list through the sanctioned peer-config
 * read (`listExposedProjects`), read once, lazily — a file without `skill.uses`
 * reads no peer config at all.
 *
 * Names resolve against EVERY project of the workspace, the activated one
 * included: a name the project exposes itself resolves to its own id, and the
 * migration skips its own id silently (M77 `m5rt1n64`) — it is no unresolved
 * name and gets no warning.
 */

import type { MigrateV6Options } from '../config.js';
import { listExposedProjects, type ExposedProject, type WorkspaceProjectRef } from '../services/exposed-projects.js';

export function v6MigrationInput(
  /** `undefined` — a project not registered yet (no own id to skip). */
  projectId: string | undefined,
  projects: () => readonly WorkspaceProjectRef[],
  readExposed: (all: readonly WorkspaceProjectRef[]) => ExposedProject[] = (all) => listExposedProjects(all),
): MigrateV6Options {
  let exposed: ExposedProject[] | null = null;
  return {
    ...(projectId !== undefined ? { projectId } : {}),
    resolveSkillName: (name) => {
      exposed ??= readExposed(projects());
      return exposed.filter((p) => p.name === name).map((p) => p.projectId);
    },
  };
}
