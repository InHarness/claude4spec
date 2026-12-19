import { describe, expect, it } from 'vitest';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { SPEC_PROJECTS_PACKAGE, type AccessConfig } from '../config.js';
import type { ProjectBuildState } from '../workspace/context-cache.js';
import { listCodeSpecProjects, type CodeSpecWorkspaceProject } from './list-code-spec-projects.js';

/**
 * 2.2.8 — M64 `88s95dfu`: the list of specification projects read from the
 * code project's `access` relation — the concrete targets of the entries
 * holding the whole `#spec-projects` package, in the relation's append order.
 */

const pkg = () => ({ allow: [...SPEC_PROJECTS_PACKAGE] });

function list(access: AccessConfig | undefined, composition: CodeSpecWorkspaceProject[], current = 'code') {
  const types = hostProjectTypeRegistry();
  return listCodeSpecProjects({
    currentProjectId: current,
    access,
    workspaceProjects: composition,
    states: new Map<string, ProjectBuildState>(composition.map((p) => [p.id, 'ready'])),
    readyName: (id) => id.toUpperCase(),
    readyReleaseCount: () => 1,
    capabilitiesOfCopy: (copy) => types.capabilitiesOfCopy(copy),
  });
}

const COMPOSITION: CodeSpecWorkspaceProject[] = [
  { id: 'code', projectType: 'codebase' },
  { id: 'a' },
  { id: 'b' },
  { id: 'c' },
];

describe('M64 — listCodeSpecProjects over `access` (2.2.8)', () => {
  it('[entity:code-spec-project-row] the row `id` is the `access` key; no `access` gives no row and every other `pages` project is a candidate', () => {
    const data = list({ b: pkg() }, COMPOSITION);
    expect(data.projects).toEqual([{ id: 'b', name: 'B', projectType: 'spec', status: 'ready' }]);
    expect(list(undefined, COMPOSITION)).toEqual({
      projects: [],
      candidates: [
        { id: 'a', name: 'A', projectType: 'spec' },
        { id: 'b', name: 'B', projectType: 'spec' },
        { id: 'c', name: 'C', projectType: 'spec' },
      ],
    });
  });

  it('7.3-01: an entry with only `releases:read` is a candidate, not a row', () => {
    const data = list({ a: { allow: ['releases:read'] }, b: pkg() }, COMPOSITION);
    expect(data.projects.map((p) => p.id)).toEqual(['b']);
    expect(data.candidates.map((c) => c.id)).toEqual(['a', 'c']);
  });

  it('7.3-05: the order is the append order of the entries, also after a later entry is added', () => {
    const access: AccessConfig = { c: pkg(), a: pkg() };
    expect(list(access, COMPOSITION).projects.map((p) => p.id)).toEqual(['c', 'a']);
    access.b = pkg();
    expect(list(access, COMPOSITION).projects.map((p) => p.id)).toEqual(['c', 'a', 'b']);
  });

  it('7.3-06: only a `"*"` entry holding the package gives an empty list', () => {
    const data = list({ '*': pkg() }, COMPOSITION);
    expect(data.projects).toEqual([]);
    expect(data.candidates.map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  it('7.3-04: an entry for the current project\'s id changes nothing', () => {
    const without = list({ a: pkg() }, COMPOSITION);
    expect(list({ code: pkg(), a: pkg() }, COMPOSITION)).toEqual(without);
    expect(list({ a: pkg(), code: pkg() }, COMPOSITION)).toEqual(without);
  });
});
