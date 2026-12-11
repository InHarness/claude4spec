/**
 * Order of the projects of one project type (M31 "Wybór projektu dla typu"):
 * alphabetical by project name, case-insensitive. Shared by the `/type/<slug>`
 * project choice, the redirect after removing a project, the project switcher
 * dropdown and the type groups on `/welcome`, so all four agree on which
 * project is "first".
 *
 * Names are compared with `localeCompare` at sensitivity `'base'` (case and
 * accents do not separate names); names equal at that level fall back to the
 * project `id`, so the order is total and stable across calls.
 */
export interface ProjectOrderItem {
  id: string;
  name: string;
}

export function compareProjectNames(a: ProjectOrderItem, b: ProjectOrderItem): number {
  const byName = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  if (byName !== 0) return byName;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}
