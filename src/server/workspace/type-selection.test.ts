import { describe, expect, it } from 'vitest';
import { selectProjectForType } from './type-selection.js';
import type { ProjectRecord, WorkspaceRecord } from './types.js';

const NAMES: Record<string, string> = {
  charlie: 'Charlie',
  bravo: 'bravo',
  aaa: 'aaa',
  delta: 'Delta',
};
const nameOf = (p: ProjectRecord) => NAMES[p.id] ?? p.id;

function workspace(projects: ProjectRecord[], byType?: Record<string, string>): WorkspaceRecord {
  return {
    name: 'default',
    mode: 'prod',
    defaultPort: 4500,
    projects,
    ...(byType ? { lastOpenedProjectByType: byType } : {}),
  };
}

const charlie: ProjectRecord = { id: 'charlie', cwd: '/r/charlie', projectType: 'spec' };
const bravo: ProjectRecord = { id: 'bravo', cwd: '/r/bravo', projectType: 'spec' };
const aaa: ProjectRecord = { id: 'aaa', cwd: '/r/aaa', projectType: 'codebase' };
// No type copy in the record = `spec`.
const delta: ProjectRecord = { id: 'delta', cwd: '/r/delta' };

describe('selectProjectForType (M31 so413fxj)', () => {
  it('[section:so413fxj] takes the project of a current lastOpenedProjectByType entry', () => {
    const ws = workspace([charlie, bravo, aaa], { spec: 'charlie', codebase: 'aaa' });
    expect(selectProjectForType(ws, 'spec', nameOf)).toBe(charlie);
    expect(selectProjectForType(ws, 'codebase', nameOf)).toBe(aaa);
  });

  it('[section:so413fxj] without an entry takes the first project of the type by name, case-insensitive; a record without a type copy is a spec', () => {
    const ws = workspace([charlie, delta, aaa, bravo]);
    expect(selectProjectForType(ws, 'spec', nameOf)).toBe(bravo);
    expect(selectProjectForType(workspace([charlie, delta]), 'spec', nameOf)).toBe(charlie);
  });

  it('[section:yj7fa9ph] an entry naming a project gone from the workspace or of another type counts as no entry', () => {
    expect(selectProjectForType(workspace([charlie, bravo], { spec: 'gone' }), 'spec', nameOf)).toBe(bravo);
    expect(selectProjectForType(workspace([charlie, bravo, aaa], { spec: 'aaa' }), 'spec', nameOf)).toBe(bravo);
  });

  it('[section:so413fxj] returns null when the workspace has no project of the type', () => {
    expect(selectProjectForType(workspace([charlie, bravo]), 'codebase', nameOf)).toBeNull();
    expect(selectProjectForType(workspace([]), 'spec', nameOf)).toBeNull();
  });

  it('falls back to the project id when no name is read', () => {
    const ws = workspace([
      { id: 'zz', cwd: '/r/zz', projectType: 'spec' },
      { id: 'yy', cwd: '/r/yy', projectType: 'spec' },
    ]);
    expect(selectProjectForType(ws, 'spec', (p) => p.id)?.id).toBe('yy');
  });
});
