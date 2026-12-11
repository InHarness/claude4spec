import { DEFAULT_PROJECT_TYPE } from '../config.js';
import { compareProjectNames } from '../../shared/project-order.js';
import { readPeerConfigSummary } from './peer-config.js';
import type { ProjectRecord, WorkspaceRecord } from './types.js';

/** The display name of a project: its `config.json` name, else its id. */
export type ProjectNameReader = (project: ProjectRecord) => string;

const defaultNameOf: ProjectNameReader = (project) => readPeerConfigSummary(project.cwd).name ?? project.id;

/**
 * M31 `so413fxj` — the project opened for a project type, in this order:
 *
 * 1. the project the type's entry in `lastOpenedProjectByType` names, when the
 *    entry is current (M31 `yj7fa9ph`: an entry naming a project no longer in
 *    the workspace, or a project of another type, is the same as no entry);
 * 2. otherwise the first project of the type in the order of the type's
 *    projects — alphabetical by name, case-insensitive (`compareProjectNames`);
 * 3. `null` when the workspace has no project of the type.
 *
 * A project's type is the copy in its registry record (absent = `spec`).
 * `workspace` should be a fresh view: the caller reads it right before.
 */
export function selectProjectForType(
  workspace: WorkspaceRecord,
  typeSlug: string,
  nameOf: ProjectNameReader = defaultNameOf,
): ProjectRecord | null {
  const ofType = workspace.projects.filter((p) => (p.projectType ?? DEFAULT_PROJECT_TYPE) === typeSlug);
  if (ofType.length === 0) return null;

  const rememberedId = workspace.lastOpenedProjectByType?.[typeSlug];
  if (rememberedId !== undefined) {
    const remembered = ofType.find((p) => p.id === rememberedId);
    if (remembered) return remembered;
  }

  const ordered = ofType
    .map((project) => ({ project, item: { id: project.id, name: nameOf(project) } }))
    .sort((a, b) => compareProjectNames(a.item, b.item));
  return ordered[0]!.project;
}
