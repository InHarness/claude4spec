/**
 * 2.2.43 — M66 (Workflow Runs): the checks of a dequeue that read the
 * workspace now (`4x1gaif3` steps 3 and 7, `35o2s4hr`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AccessConfig } from '../config.js';
import { AccessDeniedError } from '../access/access-denied.js';
import {
  artifactRootKindOf,
  workflowInputExists,
  workflowRunDispatcherAdmission,
  workspaceAccessSourceOf,
  type WorkflowInputProject,
} from './run-dequeue-checks.js';
import type { WorkflowRunQueueEntry } from './run-queue.js';

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-dequeue-checks-')));
  fs.mkdirSync(path.join(dir, '.claude4spec/plans/sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude4spec/plans/p1.md'), '# p1\n');
  fs.writeFileSync(path.join(dir, '.claude4spec/plans/sub/p2.md'), '# p2\n');
  fs.writeFileSync(path.join(dir, 'outside.md'), '# outside\n');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function projectAt(projectDir: string): WorkflowInputProject {
  const plans = { id: 'plans', kind: 'plans', dir: '.claude4spec/plans' };
  return { projectDir, roots: { byKind: (kind: string) => (kind === 'plans' ? [plans] : []) } as unknown as WorkflowInputProject['roots'] };
}

describe('step 7: the input artifact exists in its project (M66 4x1gaif3, 35o2s4hr)', () => {
  const exists = () => workflowInputExists((id) => (id === 'p' ? projectAt(dir) : null));

  it('[section:35o2s4hr] a file in the root of the input\'s artifact kind of the artifact\'s project exists; the singular kind is read as its root kind', () => {
    expect(exists()({ kind: 'plans', projectId: 'p', path: 'p1.md' })).toBe(true);
    expect(exists()({ kind: 'plan', projectId: 'p', path: 'sub/p2.md' })).toBe(true);
  });

  it('[section:35o2s4hr] a missing file, a directory, a path escaping the root, an absolute path or a project outside the workspace does not exist', () => {
    expect(exists()({ kind: 'plans', projectId: 'p', path: 'nope.md' })).toBe(false);
    expect(exists()({ kind: 'plans', projectId: 'p', path: 'sub' })).toBe(false);
    expect(exists()({ kind: 'plans', projectId: 'p', path: '../../outside.md' })).toBe(false);
    expect(exists()({ kind: 'plans', projectId: 'p', path: path.join(dir, 'outside.md') })).toBe(false);
    expect(exists()({ kind: 'plans', projectId: 'gone', path: 'p1.md' })).toBe(false);
    // A root of another kind is not looked into.
    expect(exists()({ kind: 'briefs', projectId: 'p', path: 'p1.md' })).toBe(false);
  });

  it('a symlink inside the root pointing outside it does not exist', () => {
    fs.symlinkSync(path.join(dir, 'outside.md'), path.join(dir, '.claude4spec/plans/link.md'));
    expect(exists()({ kind: 'plans', projectId: 'p', path: 'link.md' })).toBe(false);
  });

  it('a kind that names no artifact root checks nothing', () => {
    expect(artifactRootKindOf('')).toBeNull();
    expect(exists()({ kind: '', projectId: 'gone', path: 'whatever' })).toBe(true);
  });
});

describe('step 3: the dispatcher\'s workflow-runs:dispatch anew (M66 4x1gaif3)', () => {
  const entry = { runProjectId: 'code', runId: 'r1' } as WorkflowRunQueueEntry;

  function admission(row: { dispatcherProjectId: string } | null, access: AccessConfig | undefined) {
    const asked: string[] = [];
    const sourceOf = workspaceAccessSourceOf({
      workspaceProjects: () => [
        { id: 'code', cwd: dir, projectType: 'codebase' },
        { id: 'agent', cwd: dir, projectType: 'agent' },
      ],
      typeOfCopy: (copy) => (copy === 'agent' || copy === 'codebase' ? { capabilities: new Set(['workflow-runs']), others: { 'workflow-runs:dispatch': 'pick' } } : null),
      readAccess: () => access,
    });
    const admit = workflowRunDispatcherAdmission({
      dispatchRowOf: () => row,
      sourceOf: (id) => {
        asked.push(id);
        return sourceOf(id);
      },
    });
    return { admit, asked };
  }

  it('[section:4x1gaif3] a foreign dispatcher whose relation turns the cell on passes; without the entry it is ACCESS_DENIED at level 2', () => {
    expect(() => admission({ dispatcherProjectId: 'agent' }, { code: { allow: ['workflow-runs:dispatch'] } }).admit(entry)).not.toThrow();
    let err: unknown;
    try {
      admission({ dispatcherProjectId: 'agent' }, undefined).admit(entry);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AccessDeniedError);
    expect((err as AccessDeniedError).code).toBe('ACCESS_DENIED');
    expect((err as AccessDeniedError).details).toMatchObject({ level: 2, cell: 'workflow-runs:dispatch', target: 'code' });
  });

  it('[section:4x1gaif3] an entry without a dispatch index row, or dispatched from the run\'s own project, is not checked', () => {
    const none = admission(null, undefined);
    none.admit(entry);
    expect(none.asked).toEqual([]);
    const own = admission({ dispatcherProjectId: 'code' }, undefined);
    own.admit(entry);
    expect(own.asked).toEqual([]);
  });

  it('a dispatcher project no longer in the workspace has no relation to evaluate: nothing is checked', () => {
    const gone = admission({ dispatcherProjectId: 'removed' }, undefined);
    expect(() => gone.admit(entry)).not.toThrow();
    expect(gone.asked).toEqual(['removed']);
  });
});
