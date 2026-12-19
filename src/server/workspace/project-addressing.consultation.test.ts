import { describe, expect, it } from 'vitest';
import type { CellMode } from '../../shared/project-types.js';
import type { AccessConfig } from '../config.js';
import { AccessDeniedError } from '../access/access-denied.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { admitProjectConsultation, createCrossProjectReader, type ProjectAddressingDeps } from './project-addressing.js';
import type { ProjectRecord } from './types.js';

/**
 * 2.2.8 (M11 `c9fiknse`; M77 `v11xnvt3`, `3wkpfj2n`, `q7663nq1`; brief §5.5) —
 * the first refusal of a consultation (`ask`): the access evaluation of
 * `consultations:dispatch` toward the peer. A `deny` entry is level 2
 * (`ACCESS_DENIED`); the peer's consultation value is NOT a level here — it
 * stays the peer's `PROJECT_WITHOUT_CONSULTATION`, which comes after. A peer
 * outside the caller's workspace has no relation entry: the type's mode decides.
 *
 * Workspace: A (current), B (spec), D (no `Wejście: konsultacja` value).
 */

const TYPES: Record<string, readonly string[]> = {
  spec: ['pages', 'entities'],
  'no-consultation': ['sources'],
};
const capabilitiesOfCopy = (copy: string | undefined) => {
  const caps = TYPES[copy ?? 'spec'];
  return caps ? projectCapabilitySet(caps) : null;
};
const record = (id: string, projectType: string): ProjectRecord => ({ id, cwd: `/projects/${id}`, projectType });
const WORKSPACE = [record('A', 'spec'), record('B', 'spec'), record('D', 'no-consultation')];

function depsOf(mode: CellMode, access?: AccessConfig): ProjectAddressingDeps {
  return {
    currentProjectId: 'A',
    currentCapabilities: capabilitiesOfCopy('spec')!,
    currentOthers: { 'consultations:dispatch': mode },
    readAccess: () => access,
    workspaceProjects: () => WORKSPACE,
    capabilitiesOfCopy,
  };
}

function refusalOf(fn: () => void): AccessDeniedError {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(AccessDeniedError);
  const err = caught as AccessDeniedError;
  expect(err.code).toBe('ACCESS_DENIED');
  return err;
}

describe('admitProjectConsultation — consultations:dispatch before the consultation value (M11 c9fiknse)', () => {
  it('[section:c9fiknse] [section:3wkpfj2n] [section:q7663nq1] a deny entry toward the peer → ACCESS_DENIED at level 2', () => {
    const deps = depsOf('open', { B: { deny: ['consultations:dispatch'] } });
    const err = refusalOf(() => admitProjectConsultation(deps, 'B'));
    expect(err.details).toMatchObject({ level: 2, cell: 'consultations:dispatch', target: 'B' });
    // The same through the reader the turn uses.
    const viaReader = refusalOf(() => createCrossProjectReader(deps).admitConsultation('B'));
    expect(viaReader.details.level).toBe(2);
  });

  it('[section:c9fiknse] a deny entry wins even toward a peer without a consultation value — ACCESS_DENIED comes first', () => {
    const deps = depsOf('open', { D: { deny: ['consultations:dispatch'] } });
    expect(refusalOf(() => admitProjectConsultation(deps, 'D')).details.level).toBe(2);
  });

  it('[section:3wkpfj2n] the consultation value is not a level: a connected peer without one passes here (its refusal is PROJECT_WITHOUT_CONSULTATION)', () => {
    expect(() => admitProjectConsultation(depsOf('open'), 'D')).not.toThrow();
    expect(() => admitProjectConsultation(depsOf('open'), 'B')).not.toThrow();
  });

  it('[section:v11xnvt3] a type without the cell toward others → level 1', () => {
    expect(refusalOf(() => admitProjectConsultation(depsOf('none'), 'B')).details.level).toBe(1);
  });

  it('[section:c9fiknse] a peer outside the workspace has no relation entry: the type\'s mode decides', () => {
    // `open` with a deny entry for the same id: outside the workspace the entry does not apply.
    expect(() =>
      admitProjectConsultation(depsOf('open', { B: { deny: ['consultations:dispatch'] } }), 'B', undefined, { outsideWorkspace: true }),
    ).not.toThrow();
    // `pick` with an allow entry for the same id: outside the workspace it is not connected.
    const err = refusalOf(() =>
      admitProjectConsultation(depsOf('pick', { B: { allow: ['consultations:dispatch'] } }), 'B', undefined, { outsideWorkspace: true }),
    );
    expect(err.details).toMatchObject({ level: 2, target: 'B' });
    // …while inside the workspace the allow entry connects it.
    expect(() => admitProjectConsultation(depsOf('pick', { B: { allow: ['consultations:dispatch'] } }), 'B')).not.toThrow();
  });

  it('a consultation of the current project itself, inside its workspace, is not evaluated', () => {
    expect(() => admitProjectConsultation(depsOf('none'), 'A')).not.toThrow();
  });
});
