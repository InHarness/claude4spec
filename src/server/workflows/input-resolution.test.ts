/**
 * 2.1.116 — M66 (Workflow Runs): the input resolution (`zayvd1h0`) — the
 * engine's internal third operation, which turns a workflow's name, an
 * artifact and an optional artifact project into the artifact's kind, project
 * and file by the declaration's `Wejście` (L22 `nproes48`), and refuses an
 * unresolvable input with `WORKFLOW_INPUT_INVALID`.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowDeclaration } from './declaration.js';
import { relativeArtifactPath } from './declaration.js';
import {
  WORKFLOW_INPUT_INVALID,
  WorkflowInputInvalidError,
  resolveWorkflowInput,
  type WorkflowInputResolutionContext,
  type WorkflowInputResolutionRequest,
} from './input-resolution.js';
import { WORKFLOW_REGISTRY } from './registry.js';
import { PLAN_EXECUTION_WORKFLOW } from '../plan-execution/workflow.js';
import { BRIEF_IMPLEMENTATION_WORKFLOW } from '../implementations/workflow.js';

const decl = (name: string, input: WorkflowDeclaration['workflow']['input']): WorkflowDeclaration =>
  ({ workflow: { name, input, commitRepository: 'spec', runId: (i) => i.path } }) as WorkflowDeclaration;

const registry: ReadonlyMap<string, WorkflowDeclaration> = new Map([
  ['local-flow', decl('local-flow', { kind: 'plan', project: 'current' })],
  ['foreign-flow', decl('foreign-flow', { kind: 'brief', project: 'spec' })],
  [
    'strict-flow',
    decl('strict-flow', {
      kind: 'note',
      project: 'current',
      file: { description: 'a note under notes/', pathOf: (a) => (a.startsWith('notes/') ? a : null) },
    }),
  ],
]);

const ctx: WorkflowInputResolutionContext = { projectId: 'app', registry };

function refusal(request: WorkflowInputResolutionRequest, at: WorkflowInputResolutionContext = ctx): WorkflowInputInvalidError {
  try {
    resolveWorkflowInput(at, request);
  } catch (err) {
    expect(err).toBeInstanceOf(WorkflowInputInvalidError);
    expect((err as WorkflowInputInvalidError).code).toBe(WORKFLOW_INPUT_INVALID);
    return err as WorkflowInputInvalidError;
  }
  throw new Error('expected WORKFLOW_INPUT_INVALID');
}

describe('input resolution (M66 zayvd1h0)', () => {
  it('[section:zayvd1h0] returns the kind, the project and the file of the artifact by the declaration\'s `Wejście`', () => {
    expect(resolveWorkflowInput(ctx, { workflow: 'local-flow', artifact: 'rollout.md' })).toEqual({
      kind: 'plan',
      projectId: 'app',
      path: 'rollout.md',
    });
    expect(resolveWorkflowInput(ctx, { workflow: 'foreign-flow', artifact: 'v1-to-v2.md', artifactProjectId: 'spec-a' })).toEqual({
      kind: 'brief',
      projectId: 'spec-a',
      path: 'v1-to-v2.md',
    });
    expect(resolveWorkflowInput(ctx, { workflow: 'strict-flow', artifact: 'notes/a.md' })).toEqual({
      kind: 'note',
      projectId: 'app',
      path: 'notes/a.md',
    });
  });

  it('[section:zayvd1h0] a current-project input takes the ordering project; naming the same project is accepted', () => {
    expect(resolveWorkflowInput(ctx, { workflow: 'local-flow', artifact: './rollout.md', artifactProjectId: 'app' })).toEqual({
      kind: 'plan',
      projectId: 'app',
      path: 'rollout.md',
    });
  });

  it('[section:zayvd1h0] a name outside the workflow registry is WORKFLOW_INPUT_INVALID', () => {
    expect(refusal({ workflow: 'missing-flow', artifact: 'a.md' }).message).toMatch(/not in the workflow registry/);
    expect(refusal({ workflow: '', artifact: 'a.md' }).message).toMatch(/not in the workflow registry/);
  });

  it('[section:zayvd1h0] with capabilities, a workflow the project does not have is outside the registry for it', () => {
    const none = { has: () => false };
    const real = { projectId: 'app', capabilities: none };
    expect(refusal({ workflow: 'brief-implementation', artifact: 'a.md' }, real).message).toMatch(
      /not in the workflow registry/,
    );
  });

  it('[section:zayvd1h0] an artifact that does not match `Wejście` is WORKFLOW_INPUT_INVALID', () => {
    // Another project for a current-project input.
    expect(refusal({ workflow: 'local-flow', artifact: 'rollout.md', artifactProjectId: 'other' }).message).toMatch(/current project app/);
    // No project for an input of another project.
    expect(refusal({ workflow: 'foreign-flow', artifact: 'b.md' }).message).toMatch(/--input-project/);
    // A file the declaration cannot name.
    for (const artifact of ['', '/abs/rollout.md', '../rollout.md', 'a//b.md', 'rollout.txt', 'a\\b.md']) {
      expect(refusal({ workflow: 'local-flow', artifact }).message).toMatch(/does not match the input of workflow local-flow/);
    }
    expect(refusal({ workflow: 'strict-flow', artifact: 'a.md' }).message).toMatch(/a note under notes\//);
  });

  it('[section:zayvd1h0] the default file rule is a relative POSIX markdown path', () => {
    expect(relativeArtifactPath('a/b.md')).toBe('a/b.md');
    expect(relativeArtifactPath('./b.md')).toBe('b.md');
    expect(relativeArtifactPath('C:/b.md')).toBeNull();
    expect(relativeArtifactPath('a/./b.md')).toBeNull();
  });
});

describe('input of the registered workflows', () => {
  it('[section:bvz0j1vx] plan-execution: the plan file of the current project, relative to the plans directory', () => {
    expect(PLAN_EXECUTION_WORKFLOW.workflow.input.file).toBeDefined();
    const at = { projectId: 'app', registry: WORKFLOW_REGISTRY };
    expect(resolveWorkflowInput(at, { workflow: 'plan-execution', artifact: 'silnik-workflow.md' })).toEqual({
      kind: 'plan',
      projectId: 'app',
      path: 'silnik-workflow.md',
    });
    expect(refusal({ workflow: 'plan-execution', artifact: 'silnik-workflow.md', artifactProjectId: 'spec' }, at).code).toBe(
      WORKFLOW_INPUT_INVALID,
    );
    expect(refusal({ workflow: 'plan-execution', artifact: '../silnik-workflow.md' }, at).message).toMatch(/plans directory/);
  });

  it('[section:zayvd1h0] brief-implementation: 2.1.121 (M65 `zz8f1kjj`) a brief of the current project, relative to its briefs directory', () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.input.file).toBeDefined();
    const at = { projectId: 'code', registry: WORKFLOW_REGISTRY };
    expect(resolveWorkflowInput(at, { workflow: 'brief-implementation', artifact: '2-1-99-to-2-1-100.md' })).toEqual({
      kind: 'brief',
      projectId: 'code',
      path: '2-1-99-to-2-1-100.md',
    });
    expect(refusal({ workflow: 'brief-implementation', artifact: '2-1-99-to-2-1-100.md', artifactProjectId: 'app-spec' }, at).code).toBe(
      WORKFLOW_INPUT_INVALID,
    );
  });
});
